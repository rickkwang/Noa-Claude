// @ts-nocheck
import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk'
import { randomUUID } from 'crypto'
import type { GoogleAuth } from 'google-auth-library'
import {
  checkAndRefreshOAuthTokenIfNeeded,
  getAnthropicApiKey,
  getApiKeyFromApiKeyHelper,
  getClaudeAIOAuthTokens,
  isClaudeAISubscriber,
  refreshAndGetAwsCredentials,
  refreshGcpCredentialsIfNeeded,
} from 'src/utils/auth.js'
import { getNoaUserAgent, getUserAgent } from 'src/utils/http.js'
import { getSmallFastModel } from 'src/utils/model/model.js'
import {
  getAPIProvider,
  isDirectFirstParty,
  isFirstPartyAnthropicBaseUrl,
  isThirdPartyAnthropicCompatibleProvider,
} from 'src/utils/model/providers.js'
import { getProxyFetchOptions } from 'src/utils/proxy.js'
import { createOpenAIShimClient } from './openaiShim.js'
import {
  getIsNonInteractiveSession,
  getSessionId,
} from '../../bootstrap/state.js'
import { getOauthConfig } from '../../constants/oauth.js'
import { isDebugToStdErr, logForDebugging } from '../../utils/debug.js'
import {
  getAWSRegion,
  getClaudeConfigHomeDir,
  getVertexRegionForModel,
  isEnvTruthy,
} from '../../utils/envUtils.js'
import {
  getGeminiAuthMissingCredentialHint,
  resolveGeminiCredential,
} from '../../utils/geminiAuth.js'

/**
 * Environment variables for different client types:
 *
 * Direct API:
 * - ANTHROPIC_API_KEY: Required for direct API access
 *
 * AWS Bedrock:
 * - AWS credentials configured via aws-sdk defaults
 * - AWS_REGION or AWS_DEFAULT_REGION: Sets the AWS region for all models (default: us-east-1)
 * - ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION: Optional. Override AWS region specifically for the small fast model (Haiku)
 *
 * Foundry (Azure):
 * - ANTHROPIC_FOUNDRY_RESOURCE: Your Azure resource name (e.g., 'my-resource')
 *   For the full endpoint: https://{resource}.services.ai.azure.com/anthropic/v1/messages
 * - ANTHROPIC_FOUNDRY_BASE_URL: Optional. Alternative to resource - provide full base URL directly
 *   (e.g., 'https://my-resource.services.ai.azure.com')
 *
 * Authentication (one of the following):
 * - ANTHROPIC_FOUNDRY_API_KEY: Your Microsoft Foundry API key (if using API key auth)
 * - Azure AD authentication: If no API key is provided, uses DefaultAzureCredential
 *   which supports multiple auth methods (environment variables, managed identity,
 *   Azure CLI, etc.). See: https://docs.microsoft.com/en-us/javascript/api/@azure/identity
 *
 * Vertex AI:
 * - Model-specific region variables (highest priority):
 *   - VERTEX_REGION_CLAUDE_3_5_HAIKU: Region for Claude 3.5 Haiku model
 *   - VERTEX_REGION_CLAUDE_HAIKU_4_5: Region for Claude Haiku 4.5 model
 *   - VERTEX_REGION_CLAUDE_3_5_SONNET: Region for Claude 3.5 Sonnet model
 *   - VERTEX_REGION_CLAUDE_3_7_SONNET: Region for Claude 3.7 Sonnet model
 * - CLOUD_ML_REGION: Optional. The default GCP region to use for all models
 *   If specific model region not specified above
 * - ANTHROPIC_VERTEX_PROJECT_ID: Required. Your GCP project ID
 * - Standard GCP credentials configured via google-auth-library
 *
 * Priority for determining region:
 * 1. Hardcoded model-specific environment variables
 * 2. Global CLOUD_ML_REGION variable
 * 3. Default region from config
 * 4. Fallback region (us-east5)
 */

function createStderrLogger(): ClientOptions['logger'] {
  return {
    error: (msg, ...args) =>
      // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
      console.error('[Anthropic SDK ERROR]', msg, ...args),
    // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
    warn: (msg, ...args) => console.error('[Anthropic SDK WARN]', msg, ...args),
    // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
    info: (msg, ...args) => console.error('[Anthropic SDK INFO]', msg, ...args),
    debug: (msg, ...args) =>
      // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
      console.error('[Anthropic SDK DEBUG]', msg, ...args),
  }
}

/**
 * With no apiKey/authToken, the SDK lazily resolves credentials from ant-CLI
 * profiles (~/.config/anthropic), ANTHROPIC_PROFILE and WIF env vars, and a
 * profile may also supply the base URL. Noa picks credentials itself, so an
 * unauthenticated client must fail as unauthenticated instead of picking up
 * whatever else is on the machine.
 */
export class NoaAnthropic extends Anthropic {
  protected override _shouldResolveDefaultCredentials(): boolean {
    return false
  }
}

function isOpenAIApiKeyPlaceholder(value: string | undefined): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  if (!normalized) return false
  return [
    'your-api-key',
    'your_openai_api_key',
    'your-openai-api-key',
    'your_api_key',
    'openai_api_key',
    'api_key_here',
    'replace_me',
    'changeme',
  ].includes(normalized)
}

function isLikelyLocalOpenAIEndpoint(baseUrl: string): boolean {
  const value = baseUrl.trim().toLowerCase()
  return (
    value.startsWith('http://localhost:') ||
    value.startsWith('http://127.0.0.1:') ||
    value.startsWith('http://0.0.0.0:') ||
    value.startsWith('http://[::1]:')
  )
}

export function isGeminiOpenAIBaseUrl(baseUrl: string): boolean {
  const lower = baseUrl.trim().toLowerCase()
  return (
    lower.includes('generativelanguage.googleapis.com') ||
    lower.includes('googleapis.com/v1beta/openai') ||
    lower.includes('googleapis.com/v1/openai')
  )
}

// A proxy in OPENAI_BASE_URL is honored; the public OpenAI API host is not
// the Codex backend, so it (or an unset value) selects the default.
function codexBackendBaseUrl(configured: string | undefined): string {
  const fallback = 'https://chatgpt.com/backend-api/codex'
  if (!configured?.trim()) return fallback
  try {
    return new URL(configured).hostname === 'api.openai.com' ? fallback : configured
  } catch {
    return fallback
  }
}

export async function getAnthropicClient({
  apiKey,
  maxRetries,
  model,
  fetchOverride,
  source,
}: {
  apiKey?: string
  maxRetries: number
  model?: string
  fetchOverride?: ClientOptions['fetch']
  source?: string
}): Promise<Anthropic> {
  const openAICompatible = getAPIProvider() === 'openaiCompatible'
  const thirdPartyAnthropicCompatible =
    isThirdPartyAnthropicCompatibleProvider()
  const containerId = process.env.CLAUDE_CODE_CONTAINER_ID
  const remoteSessionId = process.env.CLAUDE_CODE_REMOTE_SESSION_ID
  const clientApp = process.env.CLAUDE_AGENT_SDK_CLIENT_APP
  const customHeaders = getCustomHeaders()
  const defaultHeaders: { [key: string]: string | null } = openAICompatible
    ? {
        'User-Agent': getNoaUserAgent(),
        ...customHeaders,
      }
    : thirdPartyAnthropicCompatible
      ? {
          // Keep the Claude Code client identity some vendors' coding plans
          // check; session and app identifiers stay on Anthropic's endpoints.
          'x-app': 'cli',
          'User-Agent': getUserAgent(),
          ...customHeaders,
        }
      : {
        'x-app': 'cli',
        'User-Agent': getUserAgent(),
        'X-Claude-Code-Session-Id': getSessionId(),
        ...customHeaders,
        ...(containerId ? { 'x-claude-remote-container-id': containerId } : {}),
        ...(remoteSessionId
          ? { 'x-claude-remote-session-id': remoteSessionId }
          : {}),
        // SDK consumers can identify their app/library for backend analytics
        ...(clientApp ? { 'x-client-app': clientApp } : {}),
      }

  // Log API client configuration for HFI debugging
  logForDebugging(
    `[API:request] Creating client, ANTHROPIC_CUSTOM_HEADERS present: ${!!process.env.ANTHROPIC_CUSTOM_HEADERS}, has Authorization header: ${!!customHeaders['Authorization']}`,
  )

  // Add additional protection header if enabled via env var
  const additionalProtectionEnabled = isEnvTruthy(
    process.env.CLAUDE_CODE_ADDITIONAL_PROTECTION,
  )
  if (!openAICompatible && additionalProtectionEnabled) {
    defaultHeaders['x-anthropic-additional-protection'] = 'true'
  }

  // The shim below resolves its own credential and never sends the Anthropic
  // OAuth token. Running either step here would refresh a token this request
  // cannot use and copy an Anthropic Bearer into defaultHeadersForShim, which
  // the shim keeps whenever it has no key of its own (local endpoints).

  if (isDirectFirstParty()) {
    logForDebugging('[API:auth] OAuth token check starting')
    await checkAndRefreshOAuthTokenIfNeeded()
    logForDebugging('[API:auth] OAuth token check complete')
  }

  if (!openAICompatible && !isClaudeAISubscriber()) {
    await configureApiKeyHeaders(defaultHeaders, getIsNonInteractiveSession())
  }

  const resolvedFetch = buildFetch(fetchOverride, source)

  const ARGS = {
    defaultHeaders,
    maxRetries,
    timeout: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10),
    // claude.ts has its own configurable watchdog (streamWatchdog.ts); the SDK's
    // fixed 5-minute limit would override a longer or disabled one.
    streamIdleTimeout: null,
    dangerouslyAllowBrowser: true,
    fetchOptions: getProxyFetchOptions({
      forAnthropicAPI: true,
    }) as ClientOptions['fetchOptions'],
    ...(resolvedFetch && {
      fetch: resolvedFetch,
    }),
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)) {
    const { AnthropicBedrock } = await import('@anthropic-ai/bedrock-sdk')
    // Use region override for small fast model if specified
    const awsRegion =
      model === getSmallFastModel() &&
      process.env.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION
        ? process.env.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION
        : getAWSRegion()

    const bedrockArgs: ConstructorParameters<typeof AnthropicBedrock>[0] = {
      ...ARGS,
      // Bedrock rejects the SDK's default 2026-10-21 for models below 4.7,
      // which include the default Sonnet and Haiku. The SDK moves this header
      // into the body's anthropic_version.
      defaultHeaders: { ...defaultHeaders, 'anthropic-version': 'bedrock-2023-05-31' },
      awsRegion,
      ...(isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH) && {
        skipAuth: true,
      }),
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }

    // Add API key authentication if available
    if (process.env.AWS_BEARER_TOKEN_BEDROCK) {
      bedrockArgs.skipAuth = true
      // Add the Bearer token for Bedrock API key authentication
      bedrockArgs.defaultHeaders = {
        ...bedrockArgs.defaultHeaders,
        Authorization: `Bearer ${process.env.AWS_BEARER_TOKEN_BEDROCK}`,
      }
    } else if (!isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH)) {
      // Refresh auth and get credentials with cache clearing
      const cachedCredentials = await refreshAndGetAwsCredentials()
      if (cachedCredentials) {
        bedrockArgs.awsAccessKey = cachedCredentials.accessKeyId
        bedrockArgs.awsSecretKey = cachedCredentials.secretAccessKey
        bedrockArgs.awsSessionToken = cachedCredentials.sessionToken
      }
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicBedrock(bedrockArgs) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_FOUNDRY)) {
    const { AnthropicFoundry } = await import('@anthropic-ai/foundry-sdk')
    // Determine Azure AD token provider based on configuration
    // SDK reads ANTHROPIC_FOUNDRY_API_KEY by default
    let azureADTokenProvider: (() => Promise<string>) | undefined
    if (!process.env.ANTHROPIC_FOUNDRY_API_KEY) {
      if (isEnvTruthy(process.env.CLAUDE_CODE_SKIP_FOUNDRY_AUTH)) {
        // Mock token provider for testing/proxy scenarios (similar to Vertex mock GoogleAuth).
        // Must be non-empty: the Foundry SDK rejects an empty token.
        azureADTokenProvider = () => Promise.resolve('skip-foundry-auth')
      } else {
        // Use real Azure AD authentication with DefaultAzureCredential
        const {
          DefaultAzureCredential: AzureCredential,
          getBearerTokenProvider,
        } = await import('@azure/identity')
        azureADTokenProvider = getBearerTokenProvider(
          new AzureCredential(),
          'https://cognitiveservices.azure.com/.default',
        )
      }
    }

    const foundryArgs: ConstructorParameters<typeof AnthropicFoundry>[0] = {
      ...ARGS,
      ...(azureADTokenProvider && { azureADTokenProvider }),
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicFoundry(foundryArgs) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_VERTEX)) {
    // Refresh GCP credentials if gcpAuthRefresh is configured and credentials are expired
    // This is similar to how we handle AWS credential refresh for Bedrock
    if (!isEnvTruthy(process.env.CLAUDE_CODE_SKIP_VERTEX_AUTH)) {
      await refreshGcpCredentialsIfNeeded()
    }

    const [{ AnthropicVertex }, { GoogleAuth }] = await Promise.all([
      import('@anthropic-ai/vertex-sdk'),
      import('google-auth-library'),
    ])
    // TODO: Cache either GoogleAuth instance or AuthClient to improve performance
    // Currently we create a new GoogleAuth instance for every getAnthropicClient() call
    // This could cause repeated authentication flows and metadata server checks
    // However, caching needs careful handling of:
    // - Credential refresh/expiration
    // - Environment variable changes (GOOGLE_APPLICATION_CREDENTIALS, project vars)
    // - Cross-request auth state management
    // See: https://github.com/googleapis/google-auth-library-nodejs/issues/390 for caching challenges

    // Prevent metadata server timeout by providing projectId as fallback
    // google-auth-library checks project ID in this order:
    // 1. Environment variables (GCLOUD_PROJECT, GOOGLE_CLOUD_PROJECT, etc.)
    // 2. Credential files (service account JSON, ADC file)
    // 3. gcloud config
    // 4. GCE metadata server (causes 12s timeout outside GCP)
    //
    // We only set projectId if user hasn't configured other discovery methods
    // to avoid interfering with their existing auth setup

    // Check project environment variables in same order as google-auth-library
    // See: https://github.com/googleapis/google-auth-library-nodejs/blob/main/src/auth/googleauth.ts
    const hasProjectEnvVar =
      process.env['GCLOUD_PROJECT'] ||
      process.env['GOOGLE_CLOUD_PROJECT'] ||
      process.env['gcloud_project'] ||
      process.env['google_cloud_project']

    // Check for credential file paths (service account or ADC)
    // Note: We're checking both standard and lowercase variants to be safe,
    // though we should verify what google-auth-library actually checks
    const hasKeyFile =
      process.env['GOOGLE_APPLICATION_CREDENTIALS'] ||
      process.env['google_application_credentials']

    const googleAuth = isEnvTruthy(process.env.CLAUDE_CODE_SKIP_VERTEX_AUTH)
      ? ({
          // Mock GoogleAuth for testing/proxy scenarios
          // vertex-sdk calls .catch() on the promise and .get() on the headers.
          getClient: async () => ({
            getRequestHeaders: () => new Headers(),
          }),
        } as unknown as GoogleAuth)
      : new GoogleAuth({
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
          // Only use ANTHROPIC_VERTEX_PROJECT_ID as last resort fallback
          // This prevents the 12-second metadata server timeout when:
          // - No project env vars are set AND
          // - No credential keyfile is specified AND
          // - ADC file exists but lacks project_id field
          //
          // Risk: If auth project != API target project, this could cause billing/audit issues
          // Mitigation: Users can set GOOGLE_CLOUD_PROJECT to override
          ...(hasProjectEnvVar || hasKeyFile
            ? {}
            : {
                projectId: process.env.ANTHROPIC_VERTEX_PROJECT_ID,
              }),
        })

    const vertexArgs: ConstructorParameters<typeof AnthropicVertex>[0] = {
      ...ARGS,
      region: getVertexRegionForModel(model),
      googleAuth,
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicVertex(vertexArgs) as unknown as Anthropic
  }

  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)) {
    if (process.env.NOA_CLAUDE_OPENAI_AUTH === 'chatgpt') {
      // Prefer the official Codex OAuth credential when it is already present;
      // its token is accepted by chatgpt.com/backend-api/codex, while Noa's
      // standalone SIWC token is only accepted by api.openai.com/v1.
      const {
        expireChatGPTAccessToken,
        refreshCodexChatGPTAccessToken,
        resolveChatGPTCredential,
      } = await import('./chatgptAuth.js')
      const credential = await resolveChatGPTCredential()
      const accessToken = credential.accessToken
      const useCodexBackend = credential.codexBackend
      const sessionId = getSessionId()
      const accountId = credential.accountId || process.env.CHATGPT_ACCOUNT_ID?.trim()
      const baseFetch = (resolvedFetch as typeof fetch | undefined) ?? globalThis.fetch
      return createOpenAIShimClient({
        apiKey: accessToken,
        baseURL: useCodexBackend
          ? codexBackendBaseUrl(process.env.OPENAI_BASE_URL)
          : process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        defaultHeaders: useCodexBackend
          ? {
              ...defaultHeaders,
              ...(accountId ? { 'chatgpt-account-id': accountId } : {}),
              'session-id': sessionId,
              'OpenAI-Beta': 'responses=experimental',
              Accept: 'text/event-stream',
              'x-client-request-id': sessionId,
            }
          : { ...defaultHeaders, 'session-id': sessionId },
        timeoutMs: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10),
        // A token revoked before its expiry still 401s; expire it so the
        // retry's fresh client refreshes instead of resending it.
        fetchOverride: (async (input, init) => {
          const response = await baseFetch(input, init)
          if (response.status !== 401) return response
          if (!useCodexBackend) {
            await expireChatGPTAccessToken(accessToken)
            return response
          }
          // A streamed body is consumed by the first attempt and cannot be replayed.
          const body = init?.body
          if (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams)) {
            return response
          }
          const refreshedToken = await refreshCodexChatGPTAccessToken(accessToken)
          const retryHeaders = new Headers(init?.headers)
          retryHeaders.set('Authorization', `Bearer ${refreshedToken}`)
          return baseFetch(input, { ...init, headers: retryHeaders })
        }) as typeof fetch,
        responsesApi: true,
      }) as unknown as Anthropic
    }

    // OpenAI-compatible provider using the local shim.
    // Supports OPENAI_BASE_URL for custom endpoint and OPENAI_MODEL for model override.
    const resolvedApiKey = apiKey || process.env.OPENAI_API_KEY
    const resolvedBaseUrl =
      process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'
    const defaultHeadersForShim = { ...defaultHeaders }

    if (isGeminiOpenAIBaseUrl(resolvedBaseUrl)) {
      let resolvedGemini = await resolveGeminiCredential()
      // Profile apiKey is stored in OPENAI_API_KEY by buildProviderEnv.
      // If no dedicated Gemini credential found, fall back to the profile key.
      if (resolvedGemini.kind === 'none' && resolvedApiKey) {
        resolvedGemini = { kind: 'api-key', credential: resolvedApiKey }
      }
      if (resolvedGemini.kind === 'none') {
        throw new Error(getGeminiAuthMissingCredentialHint())
      }
      if (resolvedGemini.kind === 'api-key') {
        defaultHeadersForShim['x-goog-api-key'] = resolvedGemini.credential
      } else {
        defaultHeadersForShim.Authorization = `Bearer ${resolvedGemini.credential}`
      }
    }

    if (
      isOpenAIApiKeyPlaceholder(resolvedApiKey) &&
      !isLikelyLocalOpenAIEndpoint(resolvedBaseUrl)
    ) {
      throw new Error(
        `OPENAI_API_KEY appears to be a placeholder value (${resolvedApiKey}). Replace it with a real key or unset it if your endpoint does not require Authorization.`,
      )
    }

    if (!resolvedApiKey && !process.env.OPENAI_BASE_URL) {
      throw new Error(
        `OpenAI-compatible backend requires OPENAI_API_KEY. Configure env.OPENAI_API_KEY in ${getClaudeConfigHomeDir()}/settings.json.`,
      )
    }

    return createOpenAIShimClient({
      apiKey: resolvedApiKey ?? undefined,
      baseURL: resolvedBaseUrl,
      defaultHeaders: defaultHeadersForShim,
      timeoutMs: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10),
      // Same wrapper as the Anthropic clients, so the shim's endpoints also get
      // the uncompressed-body request (see buildFetch).
      fetchOverride: resolvedFetch as typeof fetch,
    }) as unknown as Anthropic
  }

  const resolvedApiKey = apiKey || getAnthropicApiKey()
  const resolvedAuthToken = process.env.ANTHROPIC_AUTH_TOKEN

  if (
    thirdPartyAnthropicCompatible &&
    !resolvedApiKey &&
    !resolvedAuthToken
  ) {
    throw new Error(
      `Third-party Anthropic-compatible backend requires ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN. Configure env.ANTHROPIC_API_KEY in ${getClaudeConfigHomeDir()}/settings.json.`,
    )
  }

  // Determine authentication method based on available tokens.
  // For third-party Anthropic-compatible providers (for example Kimi),
  // Bearer auth via authToken is often required instead of x-api-key.
  const useThirdPartyAuthToken =
    thirdPartyAnthropicCompatible &&
    !isClaudeAISubscriber() &&
    !!resolvedAuthToken

  const resolvedKey =
    isClaudeAISubscriber() || useThirdPartyAuthToken ? null : resolvedApiKey
  const resolvedToken = isClaudeAISubscriber()
    ? getClaudeAIOAuthTokens()?.accessToken
    : useThirdPartyAuthToken
      ? resolvedAuthToken
      : undefined
  // The SDK sends API keys as Bearer. Gateways expect ANTHROPIC_API_KEY in
  // X-Api-Key and ANTHROPIC_AUTH_TOKEN in Authorization, so keep that split.
  if (thirdPartyAnthropicCompatible && resolvedKey) {
    const set = new Headers(defaultHeaders)
    if (!set.has('x-api-key')) defaultHeaders['X-Api-Key'] = resolvedKey
    if (!set.has('authorization')) defaultHeaders.Authorization = null
  }
  const resolvedBaseURL = process.env.ANTHROPIC_BASE_URL || undefined
  const debugStderr = isDebugToStdErr()

  const clientConfig: ConstructorParameters<typeof Anthropic>[0] = {
    apiKey: resolvedKey,
    authToken: resolvedToken,
    ...(resolvedBaseURL ? { baseURL: resolvedBaseURL } : {}),
    ...ARGS,
    ...(debugStderr && { logger: createStderrLogger() }),
  }

  // Reuse the first-party NoaAnthropic client across turns when config is
  // unchanged (no custom fetchOverride and no proxy/mTLS fetchOptions), avoiding
  // per-turn SDK client allocation and native RSS churn.
  if (!fetchOverride && Object.keys(ARGS.fetchOptions ?? {}).length === 0) {
    const cacheKey = JSON.stringify([
      resolvedKey,
      resolvedToken,
      resolvedBaseURL,
      ARGS.maxRetries,
      ARGS.timeout,
      ARGS.defaultHeaders,
      debugStderr,
      source ?? '',
      isFirstPartyAnthropicBaseUrl(),
    ])
    if (
      cachedFirstPartyClient &&
      cachedFirstPartyClient.key === cacheKey &&
      cachedFirstPartyClient.globalFetch === globalThis.fetch
    ) {
      return cachedFirstPartyClient.client
    }
    const client = new NoaAnthropic(clientConfig)
    cachedFirstPartyClient = {
      key: cacheKey,
      globalFetch: globalThis.fetch,
      client,
    }
    return client
  }

  return new NoaAnthropic(clientConfig)
}

let cachedFirstPartyClient:
  | { key: string; globalFetch: typeof globalThis.fetch; client: Anthropic }
  | undefined

async function configureApiKeyHeaders(
  headers: Record<string, string>,
  isNonInteractiveSession: boolean,
): Promise<void> {
  const token =
    process.env.ANTHROPIC_AUTH_TOKEN ||
    (await getApiKeyFromApiKeyHelper(isNonInteractiveSession))
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
}

function getCustomHeaders(): Record<string, string> {
  const customHeaders: Record<string, string> = {}
  const customHeadersEnv = process.env.ANTHROPIC_CUSTOM_HEADERS

  if (!customHeadersEnv) return customHeaders

  // Split by newlines to support multiple headers
  const headerStrings = customHeadersEnv.split(/\n|\r\n/)

  for (const headerString of headerStrings) {
    if (!headerString.trim()) continue

    // Parse header in format "Name: Value" (curl style). Split on first `:`
    // then trim — avoids regex backtracking on malformed long header lines.
    const colonIdx = headerString.indexOf(':')
    if (colonIdx === -1) continue
    const name = headerString.slice(0, colonIdx).trim()
    const value = headerString.slice(colonIdx + 1).trim()
    if (name) {
      customHeaders[name] = value
    }
  }

  return customHeaders
}

export const CLIENT_REQUEST_ID_HEADER = 'x-client-request-id'

function buildFetch(
  fetchOverride: ClientOptions['fetch'],
  source: string | undefined,
): ClientOptions['fetch'] {
  // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
  const inner = fetchOverride ?? globalThis.fetch
  // Only send to the first-party API — Bedrock/Vertex/Foundry don't log it
  // and unknown headers risk rejection by strict proxies (inc-4029 class).
  const injectClientRequestId = isDirectFirstParty()
  // Bun's native HTTP client prints "Decompression error: …" straight to fd 2
  // when a compressed body is truncated or corrupt (flaky third-party
  // endpoints, capture proxies that keep Content-Encoding after decoding).
  // That write bypasses Ink's stderr patch and tears the TUI, so ask other
  // endpoints for an uncompressed body; SSE gains little from compression.
  const requestIdentityEncoding = !injectClientRequestId
  return (input, init) => {
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const headers = new Headers(init?.headers)
    if (requestIdentityEncoding && !headers.has('accept-encoding')) {
      headers.set('accept-encoding', 'identity')
    }
    // Generate a client-side request ID so timeouts (which return no server
    // request ID) can still be correlated with server logs by the API team.
    // Callers that want to track the ID themselves can pre-set the header.
    if (injectClientRequestId && !headers.has(CLIENT_REQUEST_ID_HEADER)) {
      headers.set(CLIENT_REQUEST_ID_HEADER, randomUUID())
    }
    try {
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const url = input instanceof Request ? input.url : String(input)
      const id = headers.get(CLIENT_REQUEST_ID_HEADER)
      logForDebugging(
        `[API REQUEST] ${new URL(url).pathname}${id ? ` ${CLIENT_REQUEST_ID_HEADER}=${id}` : ''} source=${source ?? 'unknown'}`,
      )
    } catch {
      // never let logging crash the fetch
    }
    return inner(input, { ...init, headers })
  }
}
