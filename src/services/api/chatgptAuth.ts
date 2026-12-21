import { createHash, randomBytes, randomUUID } from 'crypto'
import { mkdir, open, readFile, rename, writeFile } from 'fs/promises'
import { createServer } from 'http'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { openBrowser } from '../../utils/browser.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import * as lockfile from '../../utils/lockfile.js'

// "Sign in with ChatGPT" for open-source / locally hosted apps: a ChatGPT plan
// pays for Responses API calls on api.openai.com.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
const RESOURCE = 'https://api.openai.com/v1'
const CALLBACK_PORT = 1455
const CALLBACK_PATH = '/auth/callback'
// Must be 127.0.0.1, not localhost, and identical in authorize and exchange.
const REDIRECT_URI = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`
const DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`
const REFRESH_MARGIN_MS = 3 * 60 * 1000
const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'

/** Opt-in: use the official Codex CLI's ChatGPT sign-in instead of Noa's own. */
export function codexCredentialsRequested(): boolean {
  return (
    process.env.NOA_CLAUDE_CHATGPT_CREDENTIALS === 'codex' ||
    process.env.CODEX_CREDENTIAL_SOURCE === 'oauth'
  )
}
const SIGN_IN_HINT = 'Run /login and choose ChatGPT to sign in again.'

type ChatGPTAuth = {
  // Stable per installation; OpenAI binds usage settings to it.
  hostId: string
  clientId?: string
  accountId?: string
  issuer?: string
  grantedScopes?: string[]
  idToken?: string
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
}

type CodexAuth = {
  auth_mode?: string
  last_refresh?: string
  tokens?: {
    access_token?: string
    refresh_token?: string
    account_id?: string
    id_token?: string
    oauth_provenance?: unknown
    [key: string]: unknown
  }
  oauth_provenance?: {
    client_id?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

function codexClientId(auth: CodexAuth): string | undefined {
  const provenance = auth.tokens?.oauth_provenance ?? auth.oauth_provenance
  const fromFile =
    provenance && typeof provenance === 'object'
      ? (provenance as { client_id?: unknown }).client_id
      : undefined
  return (
    (typeof fromFile === 'string' ? fromFile.trim() : '') ||
    process.env.CODEX_CLIENT_ID?.trim() ||
    undefined
  )
}

function codexAuthPath(): string {
  return join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'auth.json')
}

async function readCodexAuth(): Promise<CodexAuth | null> {
  if (!codexCredentialsRequested()) return null
  try {
    return JSON.parse(await readFile(codexAuthPath(), 'utf8')) as CodexAuth
  } catch {
    return null
  }
}

async function writeCodexAuth(auth: CodexAuth): Promise<void> {
  const path = codexAuthPath()
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  const handle = await open(tmp, 'w', 0o600)
  try {
    await handle.writeFile(JSON.stringify(auth, null, 2))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmp, path)
}

function jwtExpiry(token: string | undefined): number | undefined {
  if (!token) return undefined
  try {
    const payload = token.split('.')[1]
    if (!payload) return undefined
    const exp = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp
    return typeof exp === 'number' ? exp * 1000 : undefined
  } catch {
    return undefined
  }
}

function authPath(): string {
  return join(getClaudeConfigHomeDir(), 'chatgpt-auth.json')
}

async function readAuth(): Promise<ChatGPTAuth | null> {
  try {
    return JSON.parse(await readFile(authPath(), 'utf8')) as ChatGPTAuth
  } catch {
    return null
  }
}

async function writeAuth(auth: ChatGPTAuth): Promise<void> {
  const path = authPath()
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 })
  await rename(tmp, path)
}

function randomToken(): string {
  return randomBytes(32).toString('base64url')
}

async function requestToken(
  params: Record<string, string>,
): Promise<{ tokens: Pick<ChatGPTAuth, 'accessToken' | 'refreshToken' | 'expiresAt'>; idToken?: string; grantedScopes: string[] }> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const code = typeof data.error === 'string' ? `: ${data.error}` : ''
    throw new Error(`ChatGPT token request failed (${response.status})${code}`)
  }
  if (
    typeof data.access_token !== 'string' ||
    typeof data.refresh_token !== 'string' ||
    typeof data.expires_in !== 'number'
  ) {
    throw new Error('ChatGPT token response is missing tokens')
  }
  // A valid sign-in without this scope grants identity only, not plan usage.
  if (!String(data.scope ?? '').split(/\s+/).includes(DIRECT_SCOPE)) {
    throw new Error(`ChatGPT did not grant ${DIRECT_SCOPE}; plan usage is unavailable for this account`)
  }
  return {
    tokens: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    },
    idToken: typeof data.id_token === 'string' ? data.id_token : undefined,
    grantedScopes: String(data.scope ?? '').split(/\s+/).filter(Boolean),
  }
}

const OPENAI_ISSUER = 'https://auth.openai.com'
const OPENAI_JWKS_URL = `${OPENAI_ISSUER}/.well-known/jwks.json`

type IdTokenClaims = { sub?: unknown; iss?: unknown; aud?: unknown; exp?: unknown; nonce?: unknown }

function decodeJwtPart(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // Fall through to the shared error below.
  }
  throw new Error('ChatGPT sign-in returned an invalid ID token')
}

async function validateIdToken(idToken: string | undefined, clientId: string, nonce: string): Promise<IdTokenClaims> {
  if (!idToken) throw new Error('ChatGPT sign-in returned no ID token')
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new Error('ChatGPT sign-in returned an invalid ID token')
  const [encodedHeader, encodedClaims, encodedSignature] = parts
  if (!encodedHeader || !encodedClaims || !encodedSignature) throw new Error('ChatGPT sign-in returned an invalid ID token')
  const header = decodeJwtPart(encodedHeader)
  const claims = decodeJwtPart(encodedClaims) as IdTokenClaims
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new Error('ChatGPT sign-in returned an unsupported ID token')
  }
  if (claims.iss !== OPENAI_ISSUER ||
      (claims.aud !== clientId && !(Array.isArray(claims.aud) && claims.aud.includes(clientId))) ||
      typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now() || claims.nonce !== nonce ||
      typeof claims.sub !== 'string') {
    throw new Error('ChatGPT sign-in returned an invalid ID token claims set')
  }
  const jwks = await fetch(OPENAI_JWKS_URL, { signal: AbortSignal.timeout(10_000) }).then(response => {
    if (!response.ok) throw new Error(`ChatGPT ID token keys request failed (${response.status})`)
    return response.json() as Promise<{ keys?: Array<Record<string, unknown>> }>
  })
  const jwk = jwks.keys?.find(key => key.kid === header.kid && key.kty === 'RSA')
  if (!jwk) throw new Error('ChatGPT ID token signing key was not found')
  const key = await crypto.subtle.importKey('jwk', jwk as JsonWebKey, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key,
    Uint8Array.from(Buffer.from(encodedSignature, 'base64url')),
    new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`),
  )
  if (!valid) throw new Error('ChatGPT sign-in returned an invalid ID token signature')
  return claims
}

function waitForCallback(
  state: string,
  authorizeUrl: string,
  signal: AbortSignal | undefined,
): Promise<{ code: string; clientId?: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '', REDIRECT_URI)
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end()
        return
      }
      if (url.searchParams.get('state') !== state) {
        res.writeHead(400).end('OAuth state mismatch')
        return
      }
      const error = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      const clientId = url.searchParams.get('client_id')?.trim() || undefined
      const ok = !error && Boolean(code)
      res
        .writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(ok ? 'ChatGPT connected. You can close this window.' : 'ChatGPT was not connected.')
      finish()
      if (ok && code) resolve({ code, clientId })
      else reject(new Error(error ? `ChatGPT sign-in failed: ${error}` : 'ChatGPT sign-in returned no authorization code'))
    })
    const onAbort = () => {
      finish()
      reject(new Error('ChatGPT sign-in cancelled'))
    }
    function finish() {
      signal?.removeEventListener('abort', onAbort)
      server.close()
      // Browsers keep spare connections open; a later sign-in could receive
      // its callback on one of them and fail the state check.
      server.closeAllConnections()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(
        err.code === 'EADDRINUSE'
          ? new Error(`Port ${CALLBACK_PORT} is in use (another sign-in or the Codex CLI). Close it and try again.`)
          : err,
      )
    })
    server.listen(CALLBACK_PORT, '127.0.0.1', () => {
      void openBrowser(authorizeUrl)
    })
  })
}

/** Runs the browser sign-in and stores the resulting tokens. */
export async function loginWithChatGPT(options: {
  onAuthUrl: (url: string) => void
  signal?: AbortSignal
}): Promise<void> {
  const existing = await readAuth()
  const hostId = existing?.hostId ?? `urn:uuid:${randomUUID()}`
  const verifier = randomToken()
  const state = randomToken()
  const nonce = randomToken()
  const registeredClientId = existing?.clientId?.trim() || undefined
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    // Register only on the first sign-in; returning sign-ins reuse the issued id.
    client_id: registeredClientId ?? 'dynamic_agent_client',
    agent_name_hint: 'Noa',
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  options.onAuthUrl(url.toString())

  try {
    const { code, clientId: callbackClientId } = await waitForCallback(state, url.toString(), options.signal)
    if (callbackClientId && registeredClientId && callbackClientId !== registeredClientId) {
      throw new Error('ChatGPT sign-in returned a different client ID')
    }
    const clientId = callbackClientId ?? registeredClientId
    if (!clientId) {
      throw new Error('ChatGPT sign-in returned no issued client ID')
    }
    const { tokens, idToken, grantedScopes } = await requestToken({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      resource: RESOURCE,
    })
    const claims = await validateIdToken(idToken, clientId, nonce)
    await writeAuth({
      hostId,
      clientId,
      accountId: claims.sub as string,
      issuer: claims.iss as string,
      grantedScopes,
      idToken,
      ...tokens,
    })
  } catch (err) {
    // If a stored client_id was revoked, drop it so the next sign-in re-registers.
    if (registeredClientId && err instanceof Error && err.message.includes('invalid_client')) {
      await writeAuth({ hostId })
    }
    throw err
  }
}

let inFlightRefresh: Promise<string> | null = null
let inFlightCodexRefresh: Promise<string> | null = null

async function refreshCodexAccessToken(expectedToken?: string): Promise<string> {
  const path = codexAuthPath()
  const release = await lockfile.lock(path, {
    realpath: false,
    // Codex keeps its own empty `auth.json.lock` file; proper-lockfile's default
    // lock directory would collide with it and never be acquired.
    lockfilePath: join(dirname(path), 'auth.noa-refresh.lock'),
    retries: { retries: 30, minTimeout: 50, maxTimeout: 500 },
  })
  try {
    const auth = await readCodexAuth()
    const tokens = auth?.tokens
    if (auth?.auth_mode !== 'chatgpt' || !tokens?.access_token || !tokens.refresh_token) {
      throw new Error(`Codex ChatGPT credentials are unavailable. ${SIGN_IN_HINT}`)
    }
    // Another request may have refreshed the rejected token while this one waited.
    if (expectedToken && tokens.access_token !== expectedToken) return tokens.access_token

    const clientId = codexClientId(auth)
    if (!clientId) throw new Error('Codex OAuth credentials have no client ID. Sign in again.')
    const response = await fetch(process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE?.trim() || CODEX_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        refresh_reason: expectedToken ? 'forced' : 'proactive_expiry',
      }),
    })
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok || typeof data.access_token !== 'string') {
      // The official Codex client rotates the same refresh token. If it won
      // the race, the file already holds a newer access token: use that.
      const latest = (await readCodexAuth())?.tokens?.access_token
      if (latest && latest !== tokens.access_token && latest !== expectedToken) return latest
      const code = typeof data.error === 'string' ? `: ${data.error}` : ''
      throw new Error(`Codex token refresh failed (${response.status})${code}. ${SIGN_IN_HINT}`)
    }
    const refreshedTokens = {
      ...tokens,
      access_token: data.access_token,
      ...(typeof data.refresh_token === 'string' ? { refresh_token: data.refresh_token } : {}),
      ...(typeof data.id_token === 'string' ? { id_token: data.id_token } : {}),
    }
    await writeCodexAuth({
      ...auth,
      last_refresh: new Date().toISOString(),
      tokens: refreshedTokens,
    })
    return refreshedTokens.access_token
  } finally {
    await release()
  }
}

async function refreshAccessToken(): Promise<string> {
  // Refresh tokens rotate, so concurrent Noa processes must not both spend the
  // same one: serialize on the file and re-check after taking the lock.
  const release = await lockfile.lock(authPath(), {
    realpath: false,
    retries: { retries: 30, minTimeout: 50, maxTimeout: 500 },
  })
  try {
    const auth = await readAuth()
    if (!auth?.clientId || !auth.refreshToken) {
      throw new Error(`Not signed in to ChatGPT. ${SIGN_IN_HINT}`)
    }
    if (auth.accessToken && (auth.expiresAt ?? 0) - REFRESH_MARGIN_MS > Date.now()) {
      return auth.accessToken
    }
    const { tokens } = await requestToken({
      grant_type: 'refresh_token',
      client_id: auth.clientId,
      refresh_token: auth.refreshToken,
      resource: RESOURCE,
    }).catch(err => {
      throw new Error(`${err instanceof Error ? err.message : String(err)}. ${SIGN_IN_HINT}`)
    })
    await writeAuth({ ...auth, ...tokens })
    return tokens.accessToken!
  } finally {
    await release()
  }
}

/** A valid access token for ChatGPT/Codex, refreshed when close to expiry. */
export async function getChatGPTAccessToken(preloaded?: CodexAuth | null): Promise<string> {
  const codex = preloaded === undefined ? await readCodexAuth() : preloaded
  const codexToken = codex?.tokens?.access_token
  if (codex?.auth_mode === 'chatgpt' && codexToken) {
    if ((jwtExpiry(codexToken) ?? 0) - REFRESH_MARGIN_MS > Date.now()) return codexToken
    inFlightCodexRefresh ??= refreshCodexAccessToken().finally(() => {
      inFlightCodexRefresh = null
    })
    return inFlightCodexRefresh
  }
  if (codexCredentialsRequested()) {
    throw new Error(
      'Codex ChatGPT credentials not found in auth.json. Sign in with the Codex CLI ' +
        '(`codex login`) and set cli_auth_credentials_store = "file"; keyring storage is not supported.',
    )
  }

  const auth = await readAuth()
  if (!auth?.accessToken) {
    throw new Error(`Not signed in to ChatGPT. ${SIGN_IN_HINT}`)
  }
  if ((auth.expiresAt ?? 0) - REFRESH_MARGIN_MS > Date.now()) {
    return auth.accessToken
  }
  inFlightRefresh ??= refreshAccessToken().finally(() => {
    inFlightRefresh = null
  })
  return inFlightRefresh
}

/**
 * Resolves the ChatGPT token together with the backend it is valid for, from
 * one credential read, so the two cannot disagree if Codex signs out between.
 */
export async function resolveChatGPTCredential(): Promise<{
  accessToken: string
  codexBackend: boolean
  accountId?: string
}> {
  const codex = await readCodexAuth()
  const codexBackend =
    codex?.auth_mode === 'chatgpt' && typeof codex.tokens?.access_token === 'string'
  const accessToken = await getChatGPTAccessToken(codex)
  if (!codexBackend) return { accessToken, codexBackend: false }
  return { accessToken, codexBackend: true, accountId: codex?.tokens?.account_id }
}

/** Refreshes Codex credentials after the backend rejects the current token. */
export async function refreshCodexChatGPTAccessToken(rejectedToken: string): Promise<string> {
  inFlightCodexRefresh ??= refreshCodexAccessToken(rejectedToken).finally(() => {
    inFlightCodexRefresh = null
  })
  return inFlightCodexRefresh
}

/** True when requests go to the Codex backend with the official Codex credential. */
export async function codexBackendActive(): Promise<boolean> {
  const codex = await readCodexAuth()
  return codex?.auth_mode === 'chatgpt' && typeof codex.tokens?.access_token === 'string'
}

/** Returns the account id selected by the official Codex login. */
export async function getChatGPTAccountId(): Promise<string | undefined> {
  const codex = await readCodexAuth()
  return codex?.auth_mode === 'chatgpt' ? codex.tokens?.account_id : undefined
}

/** Forces the next getChatGPTAccessToken() to refresh after the API rejected `token`. */
export async function expireChatGPTAccessToken(token: string): Promise<void> {
  const auth = await readAuth()
  // Skip if another request already replaced the rejected token.
  if (auth?.accessToken === token) await writeAuth({ ...auth, expiresAt: 0 })
}
