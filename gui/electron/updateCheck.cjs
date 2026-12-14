// Checks GitHub Releases for a newer desktop build. It only reports the release; installing it is
// macUpdateInstaller.cjs's job. Desktop releases are tagged
// gui-macos13-v<version> so old clients cannot discover an incompatible build.
// The CLI installer accepts only vX.Y.Z tags.
const http = require('http')
const https = require('https')

const RELEASES_URL = 'https://api.github.com/repos/rickkwang/Noa-Claude/releases?per_page=50'
const TAG_PATTERN = /^gui-(?:macos(\d+)-)?v(\d+\.\d+\.\d+)$/
const TIMEOUT_MS = 10000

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

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    // NOA_UPDATE_FEED may point at a local http:// server for testing; the default feed is https.
    const client = url.startsWith('https:') ? https : http
    const request = client.get(url, { headers: { 'User-Agent': 'Noa-Agent', Accept: 'application/vnd.github+json' } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`Update check failed: HTTP ${response.statusCode}`))
        return
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch {
          reject(new Error('Update check failed: invalid response'))
        }
      })
    })
    request.setTimeout(TIMEOUT_MS, () => request.destroy(new Error('Update check timed out')))
    request.on('error', reject)
  })
}

async function checkForUpdate(currentVersion, { macOSMajor = Infinity, feedUrl = process.env.NOA_UPDATE_FEED || RELEASES_URL } = {}) {
  const current = parseVersion(currentVersion)
  if (!current) throw new Error(`Unrecognized app version: ${currentVersion}`)
  const releases = await fetchJson(feedUrl)
  const compatible = pickLatest(releases, macOSMajor)
  if (compatible && isNewer(parseVersion(compatible.version), current)) return compatible
  const latest = pickLatest(releases)
  if (!latest || !isNewer(parseVersion(latest.version), current)) return null
  return { ...latest, requiresNewerMacOS: true }
}

module.exports = { checkForUpdate, pickLatest, isNewer, parseVersion }
