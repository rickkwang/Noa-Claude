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

export async function isPublicUrl(raw: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), PUBLIC_CHECK_MS) })
  try { return await Promise.race([validatePublicUrl(raw).then(() => true, () => false), timeout]) } finally { clearTimeout(timer) }
}

// The model wrote this address itself, so anything that could hold private context needs the user's approval. This checks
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
