// In-process SDK MCP server giving Personal Agent lightweight read-only access to RSS/Atom/JSON feeds and Hacker News.
import { registerSessionToolProvider, type ApproveAction } from "./agents"
import { isPersonalCwd } from "./personal"
import { readToolAccess, readWebAccess } from "./personalConnectors"
import { resolvePublicHost, validatePublicUrl, type ResolveHost } from "./publicUrl"

const SERVER = "personal_feeds"
const TIMEOUT_MS = 15_000
const MAX_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 5
const MAX_SUMMARY_CHARS = 280
const USER_AGENT = "NoaPersonalFeeds/1.0"

const FEEDS_PROMPT = `# News Feeds and Community Sources
- Use \`search_news\` to find news on a topic, company or person; its links open without asking. Use \`fetch_feed\` for RSS, Atom, JSON Feeds, newsletters, and Reddit \`.rss\` URLs (no browser needed), and \`search_hn\` for Hacker News.
- \`WebSearch\` exists only with some model providers. Without it, find pages that are not news with \`fetch_feed\` on \`https://www.bing.com/search?format=rss&q=<words>\`. With it, for X/Twitter use \`allowed_domains: ["x.com", "twitter.com"]\` and \`recency: "day"\`, and do not put a calendar date in a query that sets \`recency: "day"\`.
- For today's news or a quick roundup, run 1–3 focused searches or feeds in parallel covering the past 24 hours (\`sinceHours: 24\`). Headlines and summaries are enough for most items: open full pages (at most 1–2) only when a headline is ambiguous or the user asks to go deeper. If a source fails, go on with what you have instead of hunting for a replacement.
- Deliver news tightly in chat: synthesize only the top 3–5 stories that matter most into one compact paragraph (or 3–5 one-line takeaways) in a single bubble, without per-story mini-essays, obvious "what this means" commentary, or \`---\` splits between stories or topics. Share only the 1–2 most useful links unless the user asks for more or asks to expand a specific story. (Scheduled recurring digests still save full write-ups to \`notes/\` and post a short Briefing summary.)`

const TOOLS = [
  {
    name: "fetch_feed",
    description: "Fetch and parse an RSS, Atom, or JSON Feed URL (including Reddit .rss feeds) into structured items with title, url, publishedAt, and summary.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public HTTP or HTTPS feed URL (RSS 2.0, Atom, or JSON Feed)" },
        limit: { type: "number", description: "Maximum items to return (default 15, max 40)" },
        sinceHours: { type: "number", description: "Optional recency filter: keep only items published within the last N hours" },
      },
      required: ["url"],
    },
  },
  {
    name: "search_news",
    description: "Search recent news on any topic, in any language. Returns headlines with source, url, publishedAt and summary. Only the query is sent, to Bing News or, when that has nothing, Google News, so keep the user's private details out of it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords, in the language of the news you want" },
        sinceHours: { type: "number", description: "Optional recency filter: keep only items published within the last N hours (24 for today's news)" },
        limit: { type: "number", description: "Maximum items to return (default 12, max 30)" },
      },
      required: ["query"],
    },
  },
  {
    name: "search_hn",
    description: "Read Hacker News front-page stories or search recent tech discussions via the public HN search API.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional keywords to search for (omit to fetch current front-page stories)" },
        kind: { enum: ["front_page", "top", "recent"], description: "Ranking mode: front_page (default when query is omitted), top (relevance/points), or recent (newest first)" },
        sinceHours: { type: "number", description: "Optional recency filter in hours (e.g. 24 for the last day)" },
        limit: { type: "number", description: "Maximum stories to return (default 15, max 30)" },
      },
    },
  },
]

export interface FeedItem {
  title: string
  url: string
  publishedAt?: string
  summary?: string
  source?: string
}

export interface ParsedFeed {
  title?: string
  items: FeedItem[]
}

async function fetchPublicText(rawUrl: string, deadline: AbortSignal, resolveHost: ResolveHost): Promise<{ text: string; finalUrl: string }> {
  let current = await validatePublicUrl(rawUrl, resolveHost)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    deadline.throwIfAborted()
    const response = await fetch(current.toString(), {
      headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, application/json;q=0.9, */*;q=0.5" },
      redirect: "manual",
      signal: deadline,
    })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {})
      const location = response.headers.get("location")
      if (!location) throw new Error(`Redirect response ${response.status} missing Location header.`)
      current = await validatePublicUrl(new URL(location, current).toString(), resolveHost)
      continue
    }
    if (!response.ok) throw new Error(`Feed request failed with HTTP ${response.status}`)
    const reader = response.body?.getReader()
    if (!reader) return { text: await response.text(), finalUrl: current.toString() }
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error("Feed response exceeded 2 MB limit.")
      }
      chunks.push(value)
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { text: new TextDecoder("utf-8").decode(merged), finalUrl: current.toString() }
  }
  throw new Error("Too many redirects while fetching feed.")
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
}

function cleanText(raw: string | undefined, maxChars?: number): string {
  if (!raw) return ""
  const text = decodeEntities(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!maxChars || text.length <= maxChars) return text
  return `${text.slice(0, maxChars).trimEnd()}…`
}

function extractTag(block: string, names: string[]): string | undefined {
  for (const name of names) {
    const escaped = name.replace(":", "\\:")
    const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i"))
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return undefined
}

function extractAtomLink(block: string): string | undefined {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)]
  let fallback: string | undefined
  for (const match of links) {
    const attrs = match[1] ?? ""
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    const href = hrefMatch?.[1] ?? hrefMatch?.[2]
    if (!href) continue
    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? "alternate").toLowerCase()
    if (rel === "alternate") return decodeEntities(href)
    if (!fallback) fallback = decodeEntities(href)
  }
  return fallback
}

function normalizeDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const ms = Date.parse(cleanText(raw))
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

function resolveItemUrl(raw: string | undefined, baseUrl?: string): string {
  const cleaned = cleanText(raw)
  if (!cleaned) return ""
  try {
    const url = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned)
    // Bing News wraps each article in a click counter; the article's own address is what can be opened.
    const article = url.hostname.endsWith("bing.com") && url.pathname === "/news/apiclick.aspx" ? URL.parse(url.searchParams.get("url") ?? "") : null
    return (article?.protocol === "https:" || article?.protocol === "http:" ? article : url).toString()
  } catch {
    return cleaned
  }
}

function parseFeedContent(raw: string, baseUrl?: string): ParsedFeed {
  const trimmed = raw.trim()
  if (trimmed.startsWith("{")) {
    const json = JSON.parse(trimmed) as { title?: unknown; items?: unknown[] }
    if (!Array.isArray(json.items)) throw new Error("Unsupported JSON feed format (missing items array).")
    const items: FeedItem[] = json.items
      .map((entry: any) => ({
        title: cleanText(String(entry?.title ?? entry?.content_text ?? ""), 200) || "(untitled)",
        url: resolveItemUrl(String(entry?.url ?? entry?.external_url ?? ""), baseUrl),
        publishedAt: normalizeDate(String(entry?.date_published ?? entry?.date_modified ?? "")),
        summary: cleanText(String(entry?.summary ?? entry?.content_text ?? entry?.content_html ?? ""), MAX_SUMMARY_CHARS) || undefined,
      }))
      .filter((item) => item.url || item.title !== "(untitled)")
    return { title: typeof json.title === "string" ? cleanText(json.title) : undefined, items }
  }

  const isAtom = /<feed[\s>]/i.test(trimmed) && /<entry[\s>]/i.test(trimmed)
  if (isAtom) {
    const feedTitle = cleanText(extractTag(trimmed.split(/<entry[\s>]/i)[0] ?? "", ["title"]))
    const entries = [...trimmed.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)]
    const items: FeedItem[] = entries.map((match) => {
      const block = match[1] ?? ""
      return {
        title: cleanText(extractTag(block, ["title"]), 200) || "(untitled)",
        url: resolveItemUrl(extractAtomLink(block) ?? extractTag(block, ["link", "id"]), baseUrl),
        publishedAt: normalizeDate(extractTag(block, ["published", "updated"])),
        summary: cleanText(extractTag(block, ["summary", "content"]), MAX_SUMMARY_CHARS) || undefined,
      }
    })
    return { title: feedTitle || undefined, items }
  }

  const rssItems = [...trimmed.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)]
  if (!rssItems.length) throw new Error("Could not parse feed: no RSS <item>, Atom <entry>, or JSON Feed items found.")
  const channelHeader = trimmed.split(/<item[\s>]/i)[0] ?? ""
  const feedTitle = cleanText(extractTag(channelHeader, ["title"]))
  const items: FeedItem[] = rssItems.map((match) => {
    const block = match[1] ?? ""
    return {
      title: cleanText(extractTag(block, ["title"]), 200) || "(untitled)",
      url: resolveItemUrl(extractTag(block, ["link", "guid"]), baseUrl),
      publishedAt: normalizeDate(extractTag(block, ["pubDate", "dc:date", "published", "updated"])),
      summary: cleanText(extractTag(block, ["description", "content:encoded", "summary"]), MAX_SUMMARY_CHARS) || undefined,
      source: cleanText(extractTag(block, ["News:Source", "source"]), 80) || undefined,
    }
  })
  return { title: feedTitle || undefined, items }
}

// DNS lookup and a pending stream read do not both accept an AbortSignal.
function withinFeedDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const timeout = new Error("Feed request timed out.")
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort(timeout)
      reject(timeout)
    }, Math.max(0, ms))
    run(controller.signal).then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

export async function fetchFeed(args: Record<string, unknown>, approve: ApproveAction, { timeoutMs = TIMEOUT_MS, resolveHost = resolvePublicHost } = {}): Promise<string> {
  const url = typeof args.url === "string" ? args.url.trim() : ""
  if (!url) throw new Error("url is required.")
  const limit = Math.min(40, Math.max(1, Math.floor(Number(args.limit) || 15)))
  const sinceHours = typeof args.sinceHours === "number" && Number.isFinite(args.sinceHours) && args.sinceHours > 0 ? args.sinceHours : undefined
  // A URL can carry private context out, so a feed the model addressed itself fetches without asking only after approval.
  const startedAt = performance.now()
  const target = await withinFeedDeadline(timeoutMs, () => validatePublicUrl(url, resolveHost))
  const remainingMs = timeoutMs - (performance.now() - startedAt)
  if (remainingMs <= 0) throw new Error("Feed request timed out.")
  await approve(`Fetch feed from ${target.host}?`, { url }, { readOnly: true, webReadOrigin: target.origin, webReadUrl: target.href })
  // Keep approval outside the network budget and revalidate immediately before fetching.
  const { text, finalUrl } = await withinFeedDeadline(remainingMs, signal => fetchPublicText(target.toString(), signal, resolveHost))
  const parsed = parseFeedContent(text, finalUrl)
  const cutoffMs = sinceHours ? Date.now() - sinceHours * 3_600_000 : undefined
  const filtered = cutoffMs
    ? parsed.items.filter((item) => !item.publishedAt || Date.parse(item.publishedAt) >= cutoffMs)
    : parsed.items
  return JSON.stringify({
    feedTitle: parsed.title,
    feedUrl: finalUrl,
    returned: Math.min(filtered.length, limit),
    items: filtered.slice(0, limit),
  }, null, 2)
}

export async function searchNews(args: Record<string, unknown>, { timeoutMs = 10_000, resolveHost = resolvePublicHost } = {}): Promise<string> {
  const query = typeof args.query === "string" ? args.query.trim().slice(0, 200) : ""
  if (!query) throw new Error("query is required.")
  // It sends a query and reads the web, so either switch turns it off.
  if (readToolAccess().WebSearch === "deny" || readWebAccess() === "deny") {
    throw new Error("The user turned this off in Profile → Connectors → Agent actions. Don't look for another way to do it; tell the user.")
  }
  const limit = Math.min(30, Math.max(1, Math.floor(Number(args.limit) || 12)))
  const sinceHours = typeof args.sinceHours === "number" && Number.isFinite(args.sinceHours) && args.sinceHours > 0 ? args.sinceHours : undefined
  const bing = new URL("https://www.bing.com/news/search")
  bing.searchParams.set("q", query)
  bing.searchParams.set("format", "rss")
  // Bing otherwise answers an English query with local-language news. Its Chinese market redirects away from the feed.
  if (/^[\x20-\x7e]+$/.test(query)) bing.searchParams.set("mkt", "en-US")
  // Bing's own past-day and past-week filters; the exact cut is made below.
  if (sinceHours && sinceHours <= 168) bing.searchParams.set("qft", `interval="${sinceHours <= 24 ? 7 : 8}"`)
  const google = new URL("https://news.google.com/rss/search")
  google.searchParams.set("q", sinceHours ? `${query} when:${Math.ceil(sinceHours / 24)}d` : query)
  const [hl, gl, ceid] = /\p{Script=Han}/u.test(query) ? ["zh-CN", "CN", "CN:zh-Hans"] : ["en-US", "US", "US:en"]
  for (const [key, value] of Object.entries({ hl, gl, ceid })) google.searchParams.set(key, value)

  const cutoffMs = sinceHours ? Date.now() - sinceHours * 3_600_000 : 0
  let failure: unknown, answered = false
  for (const [provider, url] of [["Bing News", bing], ["Google News", google]] as const) {
    try {
      const { text, finalUrl } = await withinFeedDeadline(timeoutMs, (signal) => fetchPublicText(url.toString(), signal, resolveHost))
      // A search without results is a feed without items.
      const found = /<rss[\s>]/i.test(text) && !/<item[\s>]/i.test(text) ? [] : parseFeedContent(text, finalUrl).items
      answered = true
      const items = found.filter((item) => !cutoffMs || (item.publishedAt && Date.parse(item.publishedAt) >= cutoffMs))
      if (!items.length) continue
      return JSON.stringify({
        query,
        provider,
        // Its links lead to a page that only a browser can follow, and its summaries repeat the headline.
        ...(provider === "Google News" && { note: "These links do not open with WebFetch. Work from the headlines and sources." }),
        returned: Math.min(items.length, limit),
        items: items.slice(0, limit).map((item) => provider === "Google News" ? { ...item, summary: undefined } : item),
      }, null, 2)
    } catch (error) { failure ??= error }
  }
  if (!answered) throw new Error(`News search failed: ${(failure as Error).message}`)
  return JSON.stringify({ query, returned: 0, items: [] }, null, 2)
}

async function searchHackerNews(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  const kind = args.kind === "recent" || args.kind === "top" || args.kind === "front_page"
    ? args.kind
    : query ? "top" : "front_page"
  const limit = Math.min(30, Math.max(1, Math.floor(Number(args.limit) || 15)))
  const sinceHours = typeof args.sinceHours === "number" && Number.isFinite(args.sinceHours) && args.sinceHours > 0 ? args.sinceHours : undefined

  const endpoint = kind === "recent" ? "search_by_date" : "search"
  const url = new URL(`https://hn.algolia.com/api/v1/${endpoint}`)
  // The query only reaches Hacker News' own search, which no page can read back, so it needs no approval.
  url.searchParams.set("hitsPerPage", String(limit))
  url.searchParams.set("tags", kind === "front_page" ? "front_page" : "story")
  if (query) url.searchParams.set("query", query)
  if (sinceHours) {
    const cutoffSec = Math.floor((Date.now() - sinceHours * 3_600_000) / 1000)
    url.searchParams.set("numericFilters", `created_at_i>${cutoffSec}`)
  }

  const response = await fetch(url.toString(), {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Hacker News search failed with HTTP ${response.status}`)
  const data = await response.json() as { hits?: any[] }
  const stories = (data.hits ?? []).map((hit) => {
    const id = String(hit.objectID ?? "")
    const hnUrl = id ? `https://news.ycombinator.com/item?id=${id}` : ""
    return {
      title: String(hit.title ?? "(untitled)"),
      url: typeof hit.url === "string" && hit.url ? hit.url : hnUrl,
      hnUrl,
      points: typeof hit.points === "number" ? hit.points : 0,
      comments: typeof hit.num_comments === "number" ? hit.num_comments : 0,
      author: typeof hit.author === "string" ? hit.author : undefined,
      publishedAt: typeof hit.created_at === "string" ? hit.created_at : undefined,
    }
  })
  return JSON.stringify({ kind, query: query || undefined, returned: stories.length, stories }, null, 2)
}

export function initPersonalFeeds(): void {
  registerSessionToolProvider((cwd) => {
    if (!isPersonalCwd(cwd)) return undefined
    return {
      server: SERVER,
      appendSystemPrompt: FEEDS_PROMPT,
      mcp: async (message, approve) => {
        const id = message.id ?? 0
        if (message.id === undefined) return { jsonrpc: "2.0", id: 0, result: {} }
        if (message.method === "initialize") {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: SERVER, version: "1.0.0" },
            },
          }
        }
        if (message.method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } }
        if (message.method === "tools/call") {
          const name = String(message.params?.name)
          const args = (message.params?.arguments ?? {}) as Record<string, unknown>
          try {
            const text = name === "fetch_feed"
              ? await fetchFeed(args, approve)
              : name === "search_news"
                ? await searchNews(args)
                : name === "search_hn"
                ? await searchHackerNews(args)
                : (() => { throw new Error(`Unknown feed tool: ${name}`) })()
            return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } }
          } catch (error) {
            return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: (error as Error).message }], isError: true } }
          }
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${message.method}` } }
      },
    }
  })
}
