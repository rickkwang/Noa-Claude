import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { checkForUpdate, parseAtomReleases, pickLatest } from "../electron/updateCheck.cjs"

// The release feed is a shared contract: the desktop release workflow publishes gui-v<version> tags,
// and the CLI installer reads only vX.Y.Z tags. Drafts, prereleases and CLI tags must never be offered.
const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  html_url: `https://example.invalid/${tag}`,
  assets: [
    { name: `Noa-Agent-${tag.replace("gui-v", "")}-arm64.dmg`, browser_download_url: `https://example.invalid/${tag}.dmg` },
  ],
  ...extra,
})

test("picks the newest published gui release and its arm64 dmg", () => {
  const latest = pickLatest([
    release("gui-v1.20.0"),
    release("v9.9.9"),
    release("gui-v1.22.0", { prerelease: true }),
    release("gui-v1.23.0", { draft: true }),
    release("gui-v1.21.1"),
  ])
  expect(latest?.version).toBe("1.21.1")
  expect(latest?.url).toBe("https://example.invalid/gui-v1.21.1.dmg")
  expect(latest?.feedUrl).toBe("https://example.invalid/")
})

test("compares versions numerically, not lexically", () => {
  expect(pickLatest([release("gui-v1.9.0"), release("gui-v1.10.0")])?.version).toBe("1.10.0")
})

test("returns null when no published gui release exists", () => {
  expect(pickLatest([release("v1.0.0"), release("gui-v2.0.0", { draft: true })])).toBeNull()
})

test("parses desktop releases from GitHub Atom feed and ignores CLI tags", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/1204280989/v1.35.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/rickkwang/Noa-Claude/releases/tag/v1.35.0"/>
    <title>Noa Claude 1.35.0</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1204280989/gui-macos13-v1.34.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/rickkwang/Noa-Claude/releases/tag/gui-macos13-v1.34.0"/>
    <title>Noa Agent 1.34.0</title>
  </entry>
</feed>`
  const latest = pickLatest(parseAtomReleases(xml), 15)
  expect(latest?.version).toBe("1.34.0")
  expect(latest?.tag).toBe("gui-macos13-v1.34.0")
  expect(latest?.url).toBe("https://github.com/rickkwang/Noa-Claude/releases/download/gui-macos13-v1.34.0/Noa-Agent-1.34.0-arm64.dmg")
  expect(latest?.feedUrl).toBe("https://github.com/rickkwang/Noa-Claude/releases/download/gui-macos13-v1.34.0/")
})

test("reuses cached releases when the feed returns 304 Not Modified", async () => {
  let requests = 0
  let sawIfNoneMatch: string | undefined
  const server = createServer((req, res) => {
    requests += 1
    sawIfNoneMatch = req.headers["if-none-match"]
    if (sawIfNoneMatch === 'W/"etag-1"') {
      res.writeHead(304)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "application/json", ETag: 'W/"etag-1"' })
    res.end(JSON.stringify([release("gui-macos13-v1.34.0")]))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  const feedUrl = `http://127.0.0.1:${address.port}/releases`
  try {
    const first = await checkForUpdate("1.33.0", { macOSMajor: 15, feedUrl })
    const second = await checkForUpdate("1.33.0", { macOSMajor: 15, feedUrl })
    expect(requests).toBe(2)
    expect(sawIfNoneMatch).toBe('W/"etag-1"')
    expect(first?.version).toBe("1.34.0")
    expect(second?.version).toBe("1.34.0")
  } finally {
    server.close()
  }
})

test("falls back to Atom feed on HTTP 403 rate limit", async () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/1204280989/gui-macos13-v1.34.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/rickkwang/Noa-Claude/releases/tag/gui-macos13-v1.34.0"/>
  </entry>
</feed>`
  const server = createServer((req, res) => {
    if (req.url === "/releases") {
      res.writeHead(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797908823" })
      res.end("rate limited")
      return
    }
    if (req.url === "/releases.atom") {
      res.writeHead(200, { "Content-Type": "application/atom+xml" })
      res.end(xml)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  const base = `http://127.0.0.1:${address.port}`
  try {
    const update = await checkForUpdate("1.33.0", { macOSMajor: 15, feedUrl: `${base}/releases`, atomUrl: `${base}/releases.atom` })
    expect(update?.version).toBe("1.34.0")
    expect(update?.tag).toBe("gui-macos13-v1.34.0")
  } finally {
    server.close()
  }
})

test("preserves rate-limit error message when Atom fallback also fails", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/releases") {
      res.writeHead(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797908823" })
      res.end("rate limited")
      return
    }
    res.writeHead(503)
    res.end("unavailable")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  const base = `http://127.0.0.1:${address.port}`
  try {
    await expect(
      checkForUpdate("1.33.0", { macOSMajor: 15, feedUrl: `${base}/releases`, atomUrl: `${base}/releases.atom` }),
    ).rejects.toThrow(/rate limited by GitHub \(HTTP 403\).*fallback failed: Update check failed: HTTP 503/)
  } finally {
    server.close()
  }
})
