// Browser sign-in path of ChatGPT auth against a scratch config dir. OpenAI's
// token and JWKS endpoints are stubbed in-process; the localhost callback is real.
//   bun scripts/e2e-chatgpt-login.ts
import assert from 'node:assert/strict'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'noa-chatgpt-login-e2e-'))
process.env.CLAUDE_CONFIG_DIR = home
// openBrowser runs this instead of opening a real browser.
process.env.BROWSER = '/usr/bin/true'
const { loginWithChatGPT } = await import('../src/services/api/chatgptAuth.ts')

const CLIENT_ID = 'client-e2e'
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
const JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json'
const CALLBACK = 'http://127.0.0.1:1455/auth/callback'
const realFetch = globalThis.fetch
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const signingKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const kid = 'e2e-kid'
const jwk = { ...signingKey.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }

let nonce = ''
let mode: 'ok' | 'bad-nonce' | 'bad-sig' | 'jwks-hang' = 'ok'

function makeIdToken(claims: Record<string, unknown>, key = signingKey.privateKey): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' })
  const body = b64(claims)
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url')
  return `${head}.${body}.${sig}`
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  if (url === JWKS_URL) {
    if (mode === 'jwks-hang') {
      return new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      )
    }
    return Response.json({ keys: [jwk] })
  }
  if (url === TOKEN_URL) {
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      iss: 'https://auth.openai.com',
      aud: CLIENT_ID,
      sub: 'acct-e2e',
      exp: now + 3600,
      nonce: mode === 'bad-nonce' ? 'someone-else' : nonce,
    }
    const idToken = makeIdToken(claims, mode === 'bad-sig' ? otherKey.privateKey : signingKey.privateKey)
    return Response.json({
      access_token: 'at-e2e',
      refresh_token: 'rt-e2e',
      expires_in: 3600,
      id_token: idToken,
      scope: 'openid profile email offline_access chatgpt.tokens.use.direct',
    })
  }
  return realFetch(input, init)
}) as typeof fetch

async function hitCallback(query: Record<string, string>): Promise<void> {
  const search = new URLSearchParams(query).toString()
  for (let i = 0; i < 100; i++) {
    try {
      const res = await realFetch(`${CALLBACK}?${search}`)
      assert.equal(res.status, 200)
      return
    } catch {
      await sleep(50) // callback server is not listening yet
    }
  }
  throw new Error('callback server never listened')
}

async function runLogin(): Promise<{ done: Promise<void> }> {
  let authUrl = ''
  const done = loginWithChatGPT({ onAuthUrl: url => { authUrl = url } })
  done.catch(() => {}) // the caller asserts on this promise
  for (let i = 0; i < 100 && !authUrl; i++) await sleep(20)
  assert.ok(authUrl, 'authorize URL was never produced')
  const params = new URL(authUrl).searchParams
  nonce = params.get('nonce') ?? ''
  assert.ok(nonce, 'authorize URL carries no nonce')
  await hitCallback({ code: 'code-e2e', state: params.get('state') ?? '', client_id: CLIENT_ID })
  return { done }
}

const cases: Array<{ name: string; run: () => Promise<void> }> = [
  {
    name: 'ID token with wrong nonce is rejected',
    run: async () => {
      mode = 'bad-nonce'
      await assert.rejects((await runLogin()).done, /invalid ID token claims set/)
      assert.equal(existsSync(join(home, 'chatgpt-auth.json')), false)
    },
  },
  {
    name: 'ID token signed by another key is rejected',
    run: async () => {
      mode = 'bad-sig'
      await assert.rejects((await runLogin()).done, /invalid ID token signature/)
      assert.equal(existsSync(join(home, 'chatgpt-auth.json')), false)
    },
  },
  {
    name: 'hung JWKS request times out instead of hanging sign-in',
    run: async () => {
      mode = 'jwks-hang'
      const started = Date.now()
      await assert.rejects((await runLogin()).done, /timed out|timeout|aborted/i)
      const elapsed = Date.now() - started
      assert.ok(elapsed >= 9_000 && elapsed < 20_000, `elapsed ${elapsed}ms`)
      assert.equal(existsSync(join(home, 'chatgpt-auth.json')), false)
    },
  },
  {
    name: 'valid ID token stores account, issuer, scopes and tokens',
    run: async () => {
      mode = 'ok'
      await (await runLogin()).done
      const stored = JSON.parse(readFileSync(join(home, 'chatgpt-auth.json'), 'utf8'))
      assert.equal(stored.clientId, CLIENT_ID)
      assert.equal(stored.accountId, 'acct-e2e')
      assert.equal(stored.issuer, 'https://auth.openai.com')
      assert.deepEqual(stored.grantedScopes, ['openid', 'profile', 'email', 'offline_access', 'chatgpt.tokens.use.direct'])
      assert.equal(stored.accessToken, 'at-e2e')
      assert.equal(stored.refreshToken, 'rt-e2e')
      assert.ok(stored.idToken)
    },
  },
]

let failed = 0
try {
  for (const c of cases) {
    try {
      await c.run()
      console.log(`PASS ${c.name}`)
    } catch (err) {
      failed++
      console.log(`FAIL ${c.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
} finally {
  globalThis.fetch = realFetch
  rmSync(home, { recursive: true, force: true })
}
if (failed > 0) process.exit(1)
