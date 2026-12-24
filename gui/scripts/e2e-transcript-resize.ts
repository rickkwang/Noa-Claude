// Run from gui with bun scripts/e2e-transcript-resize.ts. Transcript rows are absolutely placed, so they must be laid
// out again on every frame in which a sliding side panel or a window drag rewraps them. A list following the bottom
// also stays there while the window gets shorter. Uses headless Chrome.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "vite"

const chrome = Bun.which("chromium") ?? Bun.which("google-chrome") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const temp = mkdtempSync(join(tmpdir(), "noa-transcript-resize-"))
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim()
// Vite reads port 0 as unset and falls back to the dev server's 5173, so reserve a free port first.
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = probe.port
probe.stop(true)
type Result = { overlap: number; gap: number; below: number; frames: number; sizes: number }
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
  // Real time, not --virtual-time-budget: virtual time skips the animation frames this check samples.
  const child = Bun.spawn([chrome, "--headless", "--no-first-run", `--user-data-dir=${join(temp, name)}`, "--window-size=1100,800", "--remote-debugging-port=0",
    `http://127.0.0.1:${port}/tests/fixtures/transcript-resize.html?${name}`], { stdout: "ignore", stderr: "ignore" })
  const timeout = setTimeout(() => child.kill(), 20_000)
  const result = await Promise.race([reported, child.exited.then(() => undefined)])
  clearTimeout(timeout)
  child.kill()
  await child.exited
  const passed = !!result && result.sizes >= 10 && result.overlap <= 1 && result.gap <= 17 && result.below <= 1
  console.log(passed ? "PASS" : "FAIL", name, result ? JSON.stringify(result) : "no result")
  return passed
}

try {
  await server.listen()
  console.log(`revision ${revision}`)
  // The first page warms Vite's dependency cache for the rest.
  const passed = [await run("dock-pinned-idle"), ...await Promise.all(["dock-scrolled-idle", "dock-pinned-busy", "window-pinned-idle", "height-pinned-idle"].map(run))]
  if (passed.includes(false)) throw new Error("The transcript was painted at stale positions while its size changed")
} finally {
  await server.close()
  rmSync(temp, { recursive: true, force: true })
}
