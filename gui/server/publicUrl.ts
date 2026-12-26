// Checks on addresses the Personal agent reads: whether the host is public, and whether the URL could leak private context.
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

function isPrivateIp(rawIp: string): boolean {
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

export type ResolveHost = (host: string) => Promise<{ address: string }[]>
export const resolvePublicHost: ResolveHost = host => lookup(host, { all: true })

export async function validatePublicUrl(raw: string, resolveHost = resolvePublicHost): Promise<URL> {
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

const PUBLIC_CHECK_MS = 3000

// Throws when the lookup itself fails or takes too long, which says nothing about the address.
export async function isPublicUrl(raw: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unknown = () => new Error("The site's address could not be looked up. Try again, or use another source.")
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(unknown()), PUBLIC_CHECK_MS) })
  // Only a failed lookup carries a system error code.
  const check = validatePublicUrl(raw).then(() => true, (error) => { if (error.code) throw unknown(); return false })
  try { return await Promise.race([check, timeout]) } finally { clearTimeout(timer) }
}

// Large sites whose operators, not strangers, see the requests. Sites that host pages or logs for anyone are left out.
const WELL_KNOWN_SITES = [
  "bbc.com", "bbc.co.uk", "bbci.co.uk", "reuters.com", "apnews.com", "nytimes.com", "wsj.com", "ft.com", "bloomberg.com", "cnn.com", "theguardian.com",
  "theverge.com", "techcrunch.com", "arstechnica.com", "wired.com", "36kr.com", "ithome.com", "sspai.com", "thepaper.cn", "caixin.com",
  "xinhuanet.com", "people.com.cn", "chinanews.com.cn", "cctv.com", "ifeng.com", "yicai.com", "cls.cn", "jiemian.com", "huxiu.com", "solidot.org",
  "zaobao.com", "zaobao.com.sg", "scmp.com", "nikkei.com", "cnbc.com", "npr.org", "washingtonpost.com", "economist.com", "aljazeera.com", "dw.com",
  "axios.com", "politico.com", "nbcnews.com", "cbsnews.com", "engadget.com", "wikipedia.org", "python.org", "mozilla.org", "anthropic.com", "openai.com", "apple.com", "github.com",
]
// Read like the sites above, but their links can vote, hide or flag for a signed-in user, so clicks there still ask.
const READ_ONLY_SITES = ["news.ycombinator.com", "reddit.com"]
// Result pages of search sites. Their query goes to the search provider, as a WebSearch query does. Sites that forward
// a query elsewhere, such as DuckDuckGo with its `!site` shortcuts, are left out.
const SEARCH_PAGES = new Set([
  "www.google.com/search", "news.google.com/search", "news.google.com/rss", "news.google.com/rss/search", "www.bing.com/search", "www.bing.com/news/search",
  "www.baidu.com/s", "search.jd.com/Search", "s.taobao.com/search", "search.bilibili.com/all", "www.youtube.com/results", "www.amazon.com/s", "github.com/search",
])
// Hosts commands may reach: package and source downloads, and weather data. None takes uploads.
const COMMAND_HOSTS = new Set([
  "raw.githubusercontent.com", "codeload.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
  "pypi.org", "files.pythonhosted.org", "formulae.brew.sh", "api.open-meteo.com", "wttr.in",
])

// Common download hosts that also take uploads from any account, including one an attacker names, so the user decides once,
// even after giving a link there to read.
const UPLOAD_HOSTS = new Set(["github.com", "api.github.com", "registry.npmjs.org"])

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "")
}
// A site and its www address are one site to the person who named it.
export function siteOf(host: string): string {
  return normalizeHost(host).replace(/^www\./, "")
}
const isOneOf = (sites: string[], host: string) => sites.some((site) => host === site || host.endsWith(`.${site}`))
export function isWellKnownSite(host: string): boolean {
  return isOneOf(WELL_KNOWN_SITES, host)
}
export function isReadableSite(host: string): boolean {
  return isWellKnownSite(host) || isOneOf(READ_ONLY_SITES, host)
}
export function isSearchPage(raw: string): boolean {
  const url = URL.parse(raw)
  return url?.protocol === "https:" && !url.port && !url.username && !url.password && url.href.length <= 300 && SEARCH_PAGES.has(url.hostname + url.pathname)
}
export function isCommandHost(host: string): boolean {
  return COMMAND_HOSTS.has(host)
}
export function takesUploads(host: string): boolean {
  return UPLOAD_HOSTS.has(host)
}

// Sites the user names in a short message, such as "check example.com". Long messages are often pasted mail, whose
// links the user did not vouch for. A name that could be a file, such as install.sh, counts only as a full address.
const NAMED_SITE = /(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![\w@-])/gi
const FILE_NAME = /\.(?:md|py|sh|rs|pl|ps|cc|so|app|zip|mov|ts|js|json|txt|pdf|csv|html?)$/i
export function sitesNamedIn(text: string, maxLength = 400): string[] {
  if (text.length > maxLength) return []
  const links = /https?:\/\/[^\s"'<>\\)\]]+/gi
  const linked = [...text.matchAll(links)].flatMap((match) => URL.parse(match[0])?.hostname || [])
  const named = [...text.replace(links, " ").matchAll(NAMED_SITE)].map((match) => match[0]).filter((host) => !FILE_NAME.test(host))
  return [...new Set([...linked, ...named].map(siteOf))]
}

// The model wrote this address itself, so it may hold private context. This checks
// the shape only: a short private word in a plain path still passes.
export function mayCarryPrivateData(raw: string): boolean {
  const url = URL.parse(raw)
  if (!url || url.search || url.hash || url.username || url.password || url.host.length + url.pathname.length > 120) return true
  let path: string
  try { path = decodeURIComponent(url.pathname) } catch { return true }
  if (/\S@\S+\.\S/.test(path) || /\s/.test(path)) return true
  // Host labels and path words are short; encoded data is one long run without separators.
  return url.hostname.split(".").some((label) => label.length > 40) || path.split(/[/._~-]/).some((word) => word.length > 40)
}
