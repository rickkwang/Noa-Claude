import assert from "node:assert/strict"

const never = new Promise<never>(() => {})
const publicAddress = [{ address: "93.184.216.34", family: 4 }]
const feedUrl = "https://feed.example.org/news"
const redirectedUrl = "https://other.example.org/news"
const feed = JSON.stringify({ title: "News", items: [{ title: "Fixture", url: "https://feed.example.org/story" }] })
let resolveHost: (host: string) => Promise<typeof publicAddress> = async () => publicAddress

const { fetchFeed } = await import(process.argv[2] ?? "../server/personalFeeds")
const timeoutMs = 80
const network = { timeoutMs, resolveHost: (host: string) => resolveHost(host) }
async function waitForDeadline(promise: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Feed call exceeded the test watchdog.")), 1000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const timesOut = (promise: Promise<unknown>) => assert.rejects(waitForDeadline(promise), /Feed request timed out/)
const allow = async () => ({ remember: false })
const savedFetch = globalThis.fetch
let fetched: string[] = []
let aborted = false

function installFetch(handler: (url: string, signal: AbortSignal) => Response | Promise<Response>) {
  fetched = []
  aborted = false
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    fetched.push(input)
    const signal = init.signal!
    signal.addEventListener("abort", () => { aborted = true }, { once: true })
    return handler(input, signal)
  }) as typeof fetch
}

try {
  installFetch(() => new Response(feed))
  const result = JSON.parse(await fetchFeed({ url: feedUrl }, async () => {
    await Bun.sleep(2 * timeoutMs)
    return allow()
  }, network))
  assert.equal(result.items[0].title, "Fixture")
  assert.deepEqual(fetched, [feedUrl])
  console.log("normal response and approval outside network deadline")

  installFetch(() => new Response(feed))
  await assert.rejects(fetchFeed({ url: feedUrl }, async () => { throw new Error("Approval denied") }, network), /Approval denied/)
  assert.deepEqual(fetched, [])
  console.log("denied approval sends no HTTP request")

  resolveHost = () => never
  await timesOut(fetchFeed({ url: feedUrl }, async () => { throw new Error("Unexpected approval") }, network))
  assert.deepEqual(fetched, [])
  console.log("initial DNS timeout occurs before approval")

  let lookups = 0
  let finishLookup!: (records: typeof publicAddress) => void
  const slowLookup = new Promise<typeof publicAddress>(resolve => { finishLookup = resolve })
  resolveHost = async () => ++lookups === 1 ? publicAddress : slowLookup
  await timesOut(fetchFeed({ url: feedUrl }, allow, network))
  finishLookup(publicAddress)
  await Bun.sleep(0)
  assert.deepEqual(fetched, [], "A DNS result arriving after timeout must not start an HTTP request")
  console.log("post-approval DNS revalidation shares budget and a late lookup sends nothing")

  resolveHost = async host => host === "other.example.org" ? never : publicAddress
  installFetch(() => new Response(null, { status: 302, headers: { Location: redirectedUrl } }))
  await timesOut(fetchFeed({ url: feedUrl }, allow, network))
  assert.deepEqual(fetched, [feedUrl])
  assert.equal(aborted, true)
  console.log("redirect DNS is bounded and no request is sent to unchecked target")

  resolveHost = async () => publicAddress
  installFetch(() => never)
  await timesOut(fetchFeed({ url: feedUrl }, allow, network))
  assert.deepEqual(fetched, [feedUrl])
  assert.equal(aborted, true)
  console.log("pending HTTP connection times out and aborts")

  let reading = false
  installFetch((_url, signal) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true })
    },
    pull() { reading = true; return never },
  })))
  await timesOut(fetchFeed({ url: feedUrl }, allow, network))
  assert.equal(reading, true)
  assert.equal(aborted, true)
  console.log("slow body times out and fetch signal aborts")
} finally {
  globalThis.fetch = savedFetch
}
