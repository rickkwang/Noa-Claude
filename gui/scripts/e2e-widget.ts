// Run from gui with bun scripts/e2e-widget.ts. Use an isolated headless browser profile.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "vite"
import { ShowWidgetTool } from "../../src/tools/ShowWidgetTool/ShowWidgetTool"

const chrome = Bun.which("chromium") ?? Bun.which("google-chrome") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const output = mkdtempSync(join(tmpdir(), "noa-widget-"))
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim()
const server = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false } })
const results: Record<string, unknown> = {}
console.log(output)
try {
  const cases = [
    ['<svg></svg>', true],
    ['<div>Legacy HTML</div>', true],
    ['<UI><Text id="t" value="A &amp; B &#x1F34E;"/></UI>', true],
    ['<UI><Slider id="s" label="Size" min="1" max="8" value="3"/><Metric from="s" id="m" label="Cost" value="2"/></UI>', true],
    ['<UI><Unknown id="x"/></UI>', false],
    ['<UI><Metric from="missing" id="m" label="Cost" value="2"/></UI>', false],
    ['<UI><Text id="t" value="broken & text"/></UI>', false],
    ['<UI><Text id="t" value="unfinished"/>', false],
    ['<UI><Trend id="t" label="Count" values="1,9007199254740993"/></UI>', false],
    ['<UI><Text id="t" value="first"/><Text id="t" value="second"/></UI>', false],
  ] as const
  for (const [widget_code, expected] of cases) {
    const result = await ShowWidgetTool.validateInput!({ title: "Example", widget_code }, {} as never)
    if (result.result !== expected || (!result.result && !result.message)) throw Error(`Unexpected tool validation for ${widget_code}`)
  }
  results.validation = cases.length
  console.log("validation PASS", cases.length)
  await server.listen()
  const address = server.httpServer!.address()
  if (!address || typeof address === "string") throw Error("No fixture server address")
  for (const [theme, width] of [["light", 550], ["dark", 320]] as const) {
    const child = Bun.spawn([chrome, "--headless", "--no-first-run", `--user-data-dir=${output}/${theme}-profile`, "--window-size=560,810",
      "--virtual-time-budget=4000", "--dump-dom", `--screenshot=${output}/${theme}.png`, `http://127.0.0.1:${address.port}/tests/fixtures/widget.html?${theme}`], { stdout: "pipe", stderr: "inherit" })
    const timeout = setTimeout(() => child.kill(), 30000)
    const dom = await new Response(child.stdout).text()
    const exit = await child.exited
    clearTimeout(timeout)
    const result = dom.match(/data-result="([^"]+)"/)?.[1]
    results[theme] = { width, exit, result }
    console.log(theme, exit, result)
    if (exit !== 0 || !result?.startsWith("PASS ")) throw Error(`${theme} visual checks failed`)
  }
} finally {
  await server.close()
  await Bun.write(join(output, "checks.json"), JSON.stringify({ command: "bun scripts/e2e-widget.ts", revision, fixture: "tests/fixtures/widget.html", results }, null, 2))
}
