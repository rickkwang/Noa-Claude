// Web search paths that don't go through Anthropic's server-side web_search
// tool: a search API the user configured, and Gemini's native Google Search
// grounding (the OpenAI-compatible Gemini endpoint rejects that tool).

import {
  getGeminiAuthMissingCredentialHint,
  resolveGeminiCredential,
} from '../../utils/geminiAuth.js'

export type SearchHit = { title: string; url: string; snippet?: string }

export type SearchRecency = 'day' | 'week' | 'month'
export type SearchTopic = 'general' | 'news'

export type SearchInput = {
  query: string
  allowed_domains?: string[]
  blocked_domains?: string[]
  recency?: SearchRecency
  topic?: SearchTopic
}

const RECENCY_PHRASE: Record<SearchRecency, string> = {
  day: 'the past 24 hours',
  week: 'the past week',
  month: 'the past month',
}

const BRAVE_FRESHNESS: Record<SearchRecency, string> = {
  day: 'pd',
  week: 'pw',
  month: 'pm',
}

/**
 * Natural-language fallback for hosted search routes that do not expose
 * structured time-range or news-vertical parameters.
 */
export function buildSearchScopeHint(input: {
  recency?: SearchRecency
  topic?: SearchTopic
}): string {
  const { recency, topic } = input
  if (topic === 'news' && recency) {
    return `\nFocus on news coverage from ${RECENCY_PHRASE[recency]}.`
  }
  if (topic === 'news') {
    return '\nFocus on recent news coverage.'
  }
  if (recency) {
    return `\nFocus on results from ${RECENCY_PHRASE[recency]}.`
  }
  return ''
}

export type SearchBackendConfig =
  | { backend: 'searxng'; url: string }
  | { backend: 'brave' | 'tavily'; apiKey: string }

const MAX_HITS = 10
const REQUEST_TIMEOUT_MS = 30_000

const BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search'
const TAVILY_URL = 'https://api.tavily.com/search'

/**
 * The search API named by NOA_CLAUDE_WEB_SEARCH_BACKEND, or null when none is
 * configured or its required URL (SearXNG) or key (Brave, Tavily) is missing. Searches then go to that
 * service on every provider, so the user opts into sending queries there.
 */
export function getConfiguredSearchBackend(
  env: NodeJS.ProcessEnv = process.env,
): SearchBackendConfig | null {
  const backend = env.NOA_CLAUDE_WEB_SEARCH_BACKEND?.trim().toLowerCase()
  const url = env.NOA_CLAUDE_WEB_SEARCH_URL?.trim()
  const apiKey = env.NOA_CLAUDE_WEB_SEARCH_API_KEY?.trim()
  if (backend === 'searxng') {
    return url ? { backend, url } : null
  }
  if (backend === 'brave' || backend === 'tavily') {
    return apiKey ? { backend, apiKey } : null
  }
  return null
}

/**
 * Turns a site the model wrote as a URL or wildcard into the bare form the
 * native tool accepts ("example.com" or "example.com/path"); subdomains are
 * matched either way.
 */
export function normalizeSearchDomain(domain: string): string {
  return domain.trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^\*?\./, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/^\*$/, '')
}

function hostMatches(url: string, domains: string[]): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return domains.some(domain => {
    const d = normalizeSearchDomain(domain)
    if (!d) return false
    const slash = d.indexOf('/')
    const hostPart = (slash === -1 ? d : d.slice(0, slash)).replace(/:\d+$/, '')
    const pathPart = slash === -1 ? '' : d.slice(slash)
    if (pathPart) {
      let path: string
      try { path = new URL(url).pathname.toLowerCase() } catch { return false }
      if (path !== pathPart && !path.startsWith(pathPart + '/')) return false
    }
    return host === hostPart || host.endsWith('.' + hostPart)
  })
}

/**
 * Applies allowed/blocked domain lists to hits. Backends without native
 * domain filtering only get these as query operators, which they may ignore.
 */
export function filterHitsByDomain(
  hits: SearchHit[],
  allowed?: string[],
  blocked?: string[],
): SearchHit[] {
  return hits.filter(
    hit =>
      (!allowed?.length || hostMatches(hit.url, allowed)) &&
      (!blocked?.length || !hostMatches(hit.url, blocked)),
  )
}

function withSiteOperators(
  query: string,
  allowed?: string[],
  blocked?: string[],
): string {
  const parts = [query]
  if (allowed?.length) {
    const sites = allowed.map(d => `site:${d}`)
    parts.push(sites.length === 1 ? sites[0]! : `(${sites.join(' OR ')})`)
  }
  for (const d of blocked ?? []) parts.push(`-site:${d}`)
  return parts.join(' ')
}

async function fetchJson(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  label: string,
): Promise<any> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  })
  if (!response.ok) {
    // The body may echo the key or account details; report the status only.
    throw new Error(`${label} search failed with HTTP ${response.status}`)
  }
  return response.json()
}

export async function searchWithBackend(
  config: SearchBackendConfig,
  input: SearchInput,
  signal: AbortSignal,
): Promise<SearchHit[]> {
  const {
    query,
    allowed_domains: allowed,
    blocked_domains: blocked,
    recency,
    topic,
  } = input
  let hits: SearchHit[]
  switch (config.backend) {
    case 'searxng': {
      // Accept the instance root or its /search endpoint.
      const root = config.url.replace(/\/+$/, '').replace(/\/search$/, '')
      const url = new URL(root + '/search')
      url.searchParams.set('q', withSiteOperators(query, allowed, blocked))
      url.searchParams.set('format', 'json')
      if (recency) url.searchParams.set('time_range', recency)
      if (topic === 'news') url.searchParams.set('categories', 'news')
      const data = await fetchJson(url.toString(), {}, signal, 'SearXNG')
      hits = (data?.results ?? []).map((r: any) => ({
        title: r.title ?? r.url,
        url: r.url,
        snippet: r.content,
      }))
      break
    }
    case 'brave': {
      const url = new URL(BRAVE_URL)
      url.searchParams.set('q', withSiteOperators(query, allowed, blocked))
      url.searchParams.set('count', String(MAX_HITS))
      if (recency) url.searchParams.set('freshness', BRAVE_FRESHNESS[recency])
      if (topic === 'news') url.searchParams.set('result_filter', 'news')
      const data = await fetchJson(
        url.toString(),
        {
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': config.apiKey,
          },
        },
        signal,
        'Brave',
      )
      const rawResults =
        topic === 'news' && Array.isArray(data?.news?.results)
          ? data.news.results
          : (data?.web?.results ?? [])
      hits = rawResults.map((r: any) => ({
        title: r.title ?? r.url,
        url: r.url,
        snippet: r.description,
      }))
      break
    }
    case 'tavily': {
      const data = await fetchJson(
        TAVILY_URL,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify({
            query,
            max_results: MAX_HITS,
            ...(topic && { topic }),
            ...(recency && { time_range: recency }),
            ...(allowed?.length && { include_domains: allowed }),
            ...(blocked?.length && { exclude_domains: blocked }),
          }),
        },
        signal,
        'Tavily',
      )
      hits = (data?.results ?? []).map((r: any) => ({
        title: r.title ?? r.url,
        url: r.url,
        snippet: r.content,
      }))
      break
    }
  }
  return filterHitsByDomain(
    hits.filter(hit => typeof hit.url === 'string' && hit.url),
    allowed,
    blocked,
  ).slice(0, MAX_HITS)
}

function geminiNativeBaseUrl(openaiBaseUrl: string): string {
  // .../v1beta/openai → .../v1beta
  return openaiBaseUrl.replace(/\/+$/, '').replace(/\/openai$/, '')
}

/**
 * One generateContent call with the google_search tool. Returns the grounded
 * answer text and the web sources it cites.
 */
export async function searchWithGemini(
  input: SearchInput,
  model: string,
  signal: AbortSignal,
): Promise<{ text: string; hits: SearchHit[] }> {
  let credential = await resolveGeminiCredential()
  if (credential.kind === 'none' && process.env.OPENAI_API_KEY) {
    credential = { kind: 'api-key', credential: process.env.OPENAI_API_KEY }
  }
  if (credential.kind === 'none') {
    throw new Error(getGeminiAuthMissingCredentialHint())
  }
  const { query, allowed_domains: allowed, blocked_domains: blocked } = input
  const scopeHint = buildSearchScopeHint(input)
  const base = geminiNativeBaseUrl(
    process.env.OPENAI_BASE_URL ||
      'https://generativelanguage.googleapis.com/v1beta/openai',
  )
  const modelPath = model.startsWith('models/') ? model : `models/${model}`
  const data = await fetchJson(
    `${base}/${modelPath}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(credential.kind === 'api-key'
          ? { 'x-goog-api-key': credential.credential }
          : { Authorization: `Bearer ${credential.credential}` }),
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Search the web for: ${withSiteOperators(query, allowed, blocked)}${scopeHint}`,
              },
            ],
          },
        ],
        tools: [{ google_search: {} }],
      }),
    },
    signal,
    'Gemini',
  )
  const candidate = data?.candidates?.[0]
  const text = (candidate?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? '')
    .join('')
  const hits: SearchHit[] = (candidate?.groundingMetadata?.groundingChunks ?? [])
    .map((c: any) => c?.web)
    .filter((w: any) => w?.uri)
    .map((w: any) => ({ title: w.title ?? w.uri, url: w.uri }))
  // Grounding URIs are Google redirect links whose title is the source
  // domain, so the domain lists are matched against the title.
  const titleHas = (hit: SearchHit, domains: string[]) =>
    domains.some(d => hit.title.toLowerCase().includes(d.toLowerCase()))
  const visible = hits.filter(
    hit =>
      (!allowed?.length || titleHas(hit, allowed)) &&
      (!blocked?.length || !titleHas(hit, blocked)),
  )
  return { text, hits: visible }
}
