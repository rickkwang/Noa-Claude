// In-process SDK MCP server giving Personal Agent lightweight read-only access to RSS/Atom/JSON feeds and Hacker News.
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { registerSessionToolProvider, type ApproveAction } from "./agents"
import { isPersonalCwd } from "./personal"

const SERVER = "personal_feeds"
const TIMEOUT_MS = 15_000
const MAX_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 5
const MAX_SUMMARY_CHARS = 280
const USER_AGENT = "NoaPersonalFeeds/1.0"

const FEEDS_PROMPT = `# News Feeds and Community Sources
- Use \`fetch_feed\` for RSS, Atom, JSON Feeds, newsletters, and Reddit \`.rss\` URLs (no browser needed), and \`search_hn\` for Hacker News. For X/Twitter, use \`WebSearch\` with \`allowed_domains: ["x.com", "twitter.com"]\` and \`recency: "day"\`.
- For today's news or a daily digest, cover the past 24 hours with 2–3 complementary searches in parallel (e.g. \`WebSearch(topic: "news", recency: "day")\`, \`search_hn\`), and do not put a calendar date in a query that sets \`recency: "day"\`.`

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
}

export interface ParsedFeed {
  title?: string
  items: FeedItem[]
}

export function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "")
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7)
    const hexPair = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (hexPair) {
      const hi = Number.parseInt(hexPair[1]!, 16)
      const lo = Number.parseInt(hexPair[2]!, 16)
      return isPrivateIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
    }
    return isPrivateIp(mapped)
  }
  if (ip.startsWith("::") && ip.includes(".") && isPrivateIp(ip.slice(2))) return true
  if (
    ip === "::1" || ip === "::" || /^0(:0){6}:0?[01]$/.test(ip)
    || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip)
    || ip.startsWith("2002:") || /^2001:0{0,4}:/.test(ip)
  ) return true
  const parts = ip.split(".").map(Number)
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts as [number, number, number, number]
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
  }
  return false
}

type ResolveFeedHost = (host: string) => Promise<{ address: string }[]>
const resolveFeedHost: ResolveFeedHost = host => lookup(host, { all: true })

export async function validatePublicFeedUrl(raw: string, resolveHost = resolveFeedHost): Promise<URL> {
  const parsed = URL.parse(raw.trim())
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new Error("Enter a full public HTTP or HTTPS URL.")
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Refusing to fetch local or private host: ${host}`)
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error(`Refusing to fetch private IP address: ${host}`)
    return parsed
  }
  const records = await resolveHost(host)
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw new Error(`Refusing to fetch host resolving to a private address: ${host}`)
  }
  return parsed
}

async function fetchPublicText(rawUrl: string, deadline: AbortSignal, resolveHost: ResolveFeedHost): Promise<{ text: string; finalUrl: string }> {
  let current = await validatePublicFeedUrl(rawUrl, resolveHost)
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
      current = await validatePublicFeedUrl(new URL(location, current).toString(), resolveHost)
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
    return baseUrl ? new URL(cleaned, baseUrl).toString() : new URL(cleaned).toString()
  } catch {
    return cleaned
  }
}

export function parseFeedContent(raw: string, baseUrl?: string): ParsedFeed {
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

export async function fetchFeed(args: Record<string, unknown>, approve: ApproveAction, { timeoutMs = TIMEOUT_MS, resolveHost = resolveFeedHost } = {}): Promise<string> {
  const url = typeof args.url === "string" ? args.url.trim() : ""
  if (!url) throw new Error("url is required.")
  const limit = Math.min(40, Math.max(1, Math.floor(Number(args.limit) || 15)))
  const sinceHours = typeof args.sinceHours === "number" && Number.isFinite(args.sinceHours) && args.sinceHours > 0 ? args.sinceHours : undefined
  // A URL can carry private context out, so a feed the model addressed itself fetches without asking only after approval.
  const startedAt = performance.now()
  const target = await withinFeedDeadline(timeoutMs, () => validatePublicFeedUrl(url, resolveHost))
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
