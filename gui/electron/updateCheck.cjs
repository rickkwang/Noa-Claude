// Checks GitHub Releases for a newer desktop build. It only reports the release; installing it is
// macUpdateInstaller.cjs's job. Desktop releases are tagged
// gui-macos13-v<version> so old clients cannot discover an incompatible build.
// The CLI installer accepts only vX.Y.Z tags.
const http = require('http')
const https = require('https')

const RELEASES_URL = 'https://api.github.com/repos/rickkwang/Noa-Claude/releases?per_page=50'
const RELEASES_ATOM_URL = 'https://github.com/rickkwang/Noa-Claude/releases.atom'
const RELEASES_WEB_BASE = 'https://github.com/rickkwang/Noa-Claude/releases'
const TAG_PATTERN = /^gui-(?:macos(\d+)-)?v(\d+\.\d+\.\d+)$/
const TIMEOUT_MS = 10000
const responseCache = new Map()

function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? ''))
  return match ? match.slice(1).map(Number) : null
}

function isNewer(candidate, current) {
  for (let i = 0; i < 3; i += 1) {
    if (candidate[i] !== current[i]) return candidate[i] > current[i]
  }
  return false
}

// Picks the newest stable desktop release supported by the given macOS major.
function pickLatest(releases, macOSMajor = Infinity) {
  let best = null
  for (const release of Array.isArray(releases) ? releases : []) {
    if (release?.draft || release?.prerelease) continue
    const tag = String(release?.tag_name ?? '')
    const match = TAG_PATTERN.exec(tag)
    if (!match) continue
    const minimumMacOS = Number(match[1] ?? 0)
    if (minimumMacOS > macOSMajor) continue
    const version = parseVersion(match[2])
    if (!best || isNewer(version, best.version)) best = { version, release, tag, minimumMacOS }
  }
  if (!best) return null
  const assets = best.release.assets ?? []
  const dmg = assets.find((item) => /arm64\.dmg$/.test(item?.name ?? ''))
  const version = best.version.join('.')
  return {
    version,
    tag: best.tag,
    minimumMacOS: best.minimumMacOS,
    url: dmg?.browser_download_url ?? best.release.html_url,
    // electron-updater reads latest-mac.yml from the folder that holds this release's assets.
    feedUrl: dmg?.browser_download_url ? new URL('.', dmg.browser_download_url).href : `https://github.com/rickkwang/Noa-Claude/releases/download/${best.tag}/`,
    notes: best.release.html_url,
  }
}

// GitHub's Atom feed omits drafts but includes prereleases without marking them.
// Desktop prereleases must carry a non-numeric suffix (e.g. -beta.1) so TAG_PATTERN skips them.
function parseAtomReleases(xml) {
  const releases = []
  const entries = String(xml ?? '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)
  for (const [, entry] of entries) {
    const linkMatch = /<link\b[^>]*href="[^"]*\/releases\/tag\/([^"/#?]+)"/i.exec(entry)
    const idMatch = /<id>[^<]*\/([^/<>\s]+)<\/id>/i.exec(entry)
    const rawTag = linkMatch?.[1] ?? idMatch?.[1]
    if (!rawTag) continue
    let tag
    try {
      tag = decodeURIComponent(rawTag)
    } catch {
      tag = rawTag
    }
    const match = TAG_PATTERN.exec(tag)
    if (!match) continue
    const version = match[2]
    const dmgName = `Noa-Agent-${version}-arm64.dmg`
    releases.push({
      tag_name: tag,
      draft: false,
      prerelease: false,
      html_url: `${RELEASES_WEB_BASE}/tag/${tag}`,
      assets: [
        {
          name: dmgName,
          browser_download_url: `${RELEASES_WEB_BASE}/download/${tag}/${dmgName}`,
        },
      ],
    })
  }
  return releases
}

function formatRateLimitError(response) {
  const reset = Number(response.headers?.['x-ratelimit-reset'])
  if (Number.isFinite(reset) && reset > 0) {
    const time = new Date(reset * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return `Update check rate limited by GitHub (HTTP ${response.statusCode}). Try again after ${time}.`
  }
  return `Update check failed: HTTP ${response.statusCode}`
}

function fetchWithCache(url, accept, parse) {
  const cached = responseCache.get(url)
  const headers = { 'User-Agent': 'Noa-Agent', Accept: accept }
  if (cached?.etag) headers['If-None-Match'] = cached.etag
  return new Promise((resolve, reject) => {
    // NOA_UPDATE_FEED may point at a local http:// server for testing; the default feed is https.
    const client = url.startsWith('https:') ? https : http
    const request = client.get(url, { headers }, (response) => {
      if (response.statusCode === 304 && cached) {
        response.resume()
        resolve(cached.data)
        return
      }
      if (response.statusCode !== 200) {
        response.resume()
        const isRateLimit = response.statusCode === 429 || (response.statusCode === 403 && response.headers?.['x-ratelimit-remaining'] === '0')
        const error = new Error(isRateLimit ? formatRateLimitError(response) : `Update check failed: HTTP ${response.statusCode}`)
        error.statusCode = response.statusCode
        reject(error)
        return
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => {
        try {
          const data = parse(body)
          const etag = response.headers?.etag
          if (etag) responseCache.set(url, { etag, data })
          resolve(data)
        } catch {
          reject(new Error('Update check failed: invalid response'))
        }
      })
    })
    request.setTimeout(TIMEOUT_MS, () => request.destroy(new Error('Update check timed out')))
    request.on('error', reject)
  })
}

async function fetchReleases(feedUrl, atomUrl) {
  try {
    return await fetchWithCache(feedUrl, 'application/vnd.github+json', (body) => JSON.parse(body))
  } catch (err) {
    if (atomUrl && (err.statusCode === 403 || err.statusCode === 429)) {
      try {
        return await fetchWithCache(atomUrl, 'application/atom+xml, application/xml;q=0.9, */*;q=0.8', parseAtomReleases)
      } catch (fallbackErr) {
        throw new Error(`${err.message} (fallback failed: ${fallbackErr.message})`)
      }
    }
    throw err
  }
}

async function checkForUpdate(currentVersion, { macOSMajor = Infinity, feedUrl = process.env.NOA_UPDATE_FEED || RELEASES_URL, atomUrl = feedUrl === RELEASES_URL ? RELEASES_ATOM_URL : null } = {}) {
  const current = parseVersion(currentVersion)
  if (!current) throw new Error(`Unrecognized app version: ${currentVersion}`)
  const releases = await fetchReleases(feedUrl, atomUrl)
  const compatible = pickLatest(releases, macOSMajor)
  if (compatible && isNewer(parseVersion(compatible.version), current)) return compatible
  const latest = pickLatest(releases)
  if (!latest || !isNewer(parseVersion(latest.version), current)) return null
  return { ...latest, requiresNewerMacOS: true }
}

module.exports = { checkForUpdate, pickLatest, isNewer, parseVersion, parseAtomReleases }
