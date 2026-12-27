// Run from gui with bun scripts/e2e-side-chat-tabs.ts. Side chat tabs show what goes on in them,
// closing one can be undone with its unsent text, and one can move out to a task. Uses headless Chrome.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "vite"

const chrome = Bun.which("chromium") ?? Bun.which("google-chrome") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const temp = mkdtempSync(join(tmpdir(), "noa-side-chat-tabs-"))
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim()
// Vite reads port 0 as unset and falls back to the dev server's 5173, so reserve a free port first.
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = probe.port
probe.stop(true)
const waiting = new Map<string, (result: string) => void>()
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
  const reported = new Promise<string>((resolve) => waiting.set(name, resolve))
  const child = Bun.spawn([chrome, "--headless", "--no-first-run", `--user-data-dir=${join(temp, name)}`, "--window-size=700,640", "--remote-debugging-port=0",
    `http://127.0.0.1:${port}/tests/fixtures/side-chats.html?${name}`], { stdout: "ignore", stderr: "ignore" })
  const timeout = setTimeout(() => child.kill(), 30_000)
  const result = await Promise.race([reported, child.exited.then(() => undefined)])
  clearTimeout(timeout)
  child.kill()
  await child.exited
  console.log(name, result ?? "no result")
  return result === "PASS"
}

try {
  await server.listen()
  console.log(`revision ${revision}`)
  // The first page warms Vite's dependency cache for the rest.
  const passed = [await run("light-states"), ...await Promise.all(["dark-states", "light-card", "light-closed", "light-early", "dark-undo"].map(run))]
  if (passed.includes(false)) throw new Error("Side chat tabs failed")
} finally {
  await server.close()
  rmSync(temp, { recursive: true, force: true })
}
