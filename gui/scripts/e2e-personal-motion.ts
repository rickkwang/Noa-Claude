// Run from gui with bun scripts/e2e-personal-motion.ts. Samples every painted frame while Personal bubbles are sent and
// received, and while the composer changes height: none may jump, collide, vanish, pop in, arrive late or end up covered, even when the turn is stopped or fails. Uses headless Chrome.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "vite"

const chrome = Bun.which("google-chrome") ?? Bun.which("chromium") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const temp = mkdtempSync(join(tmpdir(), "noa-personal-motion-"))
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim()
// Vite reads port 0 as unset and falls back to the dev server's 5173, so reserve a free port first.
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = probe.port
probe.stop(true)
type Result = { jump: number; overlap: number; blank: number; vanished: number; strayed: number; popped: number; dipped: number; covered: number; leaked: number; frames: number }
const waiting = new Map<string, (result: Result) => void>()
const server = await createServer({
  logLevel: "error",
  cacheDir: join(temp, "vite"),
  server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  plugins: [{
    name: "collect-results",
    configureServer(vite) {
      vite.middlewares.use("/result", (request, response) => {
        let body = ""
        request.on("data", (chunk) => { body += chunk })
        request.on("end", () => {
          waiting.get(new URL(request.url ?? "", "http://localhost").search.slice(1))?.(JSON.parse(body))
          response.end()
        })
      })
    },
  }],
})

async function run(name: string): Promise<boolean> {
  const reported = new Promise<Result>((resolve) => waiting.set(name, resolve))
  const child = Bun.spawn([chrome, "--headless", "--no-first-run", `--user-data-dir=${join(temp, name)}`, "--window-size=1100,800", "--remote-debugging-port=0",
    `http://127.0.0.1:${port}/tests/fixtures/personal-motion.html?${name}`], { stdout: "ignore", stderr: "pipe" })
  const diagnostics = new Response(child.stderr).text()
  const timeout = setTimeout(() => child.kill(), 30_000)
  const result = await Promise.race([reported, child.exited.then(() => undefined)])
  clearTimeout(timeout)
  child.kill()
  const status = await child.exited
  if (!result) console.error(name, chrome, status, (await diagnostics).slice(-2000))
  const passed = !!result && result.frames >= 20 && result.jump <= 28 && result.overlap <= 4 && result.blank <= 160 && result.vanished === 0 && result.strayed <= 6
    && result.popped === 0 && result.dipped <= 40 && result.covered <= 0 && result.leaked === 0
  console.log(passed ? "PASS" : "FAIL", name, result ? JSON.stringify(result) : "no result")
  return passed
}

try {
  await server.listen()
  console.log(`revision ${revision}`)
  // Competing browsers on small CI runners distort frame timing.
  const passed = []
  for (const name of ["scrolled-send", "held-burst", "steer", "after-tool", "tall-send", "composer-grows", "burst-interrupted", "stopped", "failed"]) {
    passed.push(await run(name))
  }
  if (passed.includes(false)) throw new Error("A Personal bubble moved or appeared abruptly")
} finally {
  await server.close()
  rmSync(temp, { recursive: true, force: true })
}
