// Codex-credential path of ChatGPT sign-in against a localhost token server and
// a scratch CODEX_HOME (the real ~/.codex is never read or written):
//   bun scripts/e2e-chatgpt-codex-auth.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'noa-codex-auth-e2e-'))
const jwt = (expSec: number, tag: string) =>
  ['h', Buffer.from(JSON.stringify({ exp: expSec, tag })).toString('base64url'), 's'].join('.')
const now = Math.floor(Date.now() / 1000)
const authFile = join(home, 'auth.json')
// Codex leaves an empty lock file next to auth.json; refresh must not collide with it.
writeFileSync(join(home, 'auth.json.lock'), '')
const write = (access: string, refresh = 'r1') =>
  writeFileSync(authFile, JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: access, refresh_token: refresh, account_id: 'acct-1', id_token: 'id',
      oauth_provenance: { issuer: 'x', client_id: 'client-from-file' },
    },
  }))
const read = () => JSON.parse(readFileSync(authFile, 'utf8'))

const requests: URLSearchParams[] = []
let mode: 'ok' | 'fail-after-codex-won' = 'ok'
const server = createServer((req, res) => {
  let body = ''
  req.on('data', c => (body += c))
  req.on('end', () => {
    requests.push(new URLSearchParams(body))
    if (mode === 'fail-after-codex-won') {
      write(jwt(now + 3600, 'codex-won'), 'r-codex')
      res.writeHead(400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'refresh_token_reused' }))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ access_token: jwt(now + 3600, 'fresh'), refresh_token: 'r2' }))
  })
})
await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
const port = (server.address() as { port: number }).port

process.env.CODEX_HOME = home
process.env.NOA_CLAUDE_CHATGPT_CREDENTIALS = 'codex'
process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE = `http://127.0.0.1:${port}/oauth/token`
delete process.env.CODEX_CLIENT_ID
const auth = await import('../src/services/api/chatgptAuth.ts')
const log: string[] = []
const pass = (name: string) => log.push(`PASS ${name}`)

try {
  // 1. A valid token is returned untouched and selects the Codex backend.
  write(jwt(now + 3600, 'valid'))
  const cred = await auth.resolveChatGPTCredential()
  assert.equal(cred.codexBackend, true)
  assert.equal(cred.accountId, 'acct-1')
  assert.equal(requests.length, 0)
  pass('valid token: no refresh, Codex backend, account id')

  // 2. An expiring token refreshes with client_id from tokens.oauth_provenance and rotates the file.
  write(jwt(now + 30, 'expiring'))
  const refreshed = await auth.getChatGPTAccessToken()
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.get('client_id'), 'client-from-file')
  assert.equal(requests[0]!.get('grant_type'), 'refresh_token')
  assert.equal(requests[0]!.get('refresh_token'), 'r1')
  assert.equal(read().tokens.access_token, refreshed)
  assert.equal(read().tokens.refresh_token, 'r2')
  assert.equal(read().tokens.account_id, 'acct-1')
  pass('expiring token: refreshed, rotated, other fields preserved')

  // 3. A rejected token that is already replaced on disk is not refreshed again.
  const before = requests.length
  assert.equal(await auth.refreshCodexChatGPTAccessToken('stale-token'), refreshed)
  assert.equal(requests.length, before)
  pass('forced refresh: skipped when file already holds a newer token')

  // 4. Codex wins the refresh race: our refresh fails, we adopt its token.
  write(jwt(now + 30, 'expiring2'), 'r1')
  mode = 'fail-after-codex-won'
  const adopted = await auth.getChatGPTAccessToken()
  assert.equal(JSON.parse(Buffer.from(adopted.split('.')[1]!, 'base64url').toString()).tag, 'codex-won')
  pass('lost race: adopts the token Codex wrote')

  // 5. Opted in but no auth.json (keyring storage): clear error, no silent fallback.
  rmSync(authFile)
  await assert.rejects(auth.getChatGPTAccessToken(), /Codex ChatGPT credentials not found.*keyring/)
  pass('no auth.json: explicit error')
  console.log(log.join('\n'))
} finally {
  server.close()
  rmSync(home, { recursive: true, force: true })
}
