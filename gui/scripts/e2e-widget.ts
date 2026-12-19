// Run from gui with bun scripts/e2e-widget.ts. Use an isolated headless browser profile.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "vite"
import { ShowWidgetTool } from "../../src/tools/ShowWidgetTool/ShowWidgetTool"

const chrome = Bun.which("chromium") ?? Bun.which("google-chrome") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const output = mkdtempSync(join(tmpdir(), "noa-widget-"))
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim()
// Vite reads port 0 as unset and falls back to the dev server's 5173, so reserve a free port first.
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = probe.port
probe.stop(true)
const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, hmr: false } })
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
    ['<UI><Column><Row><Node label="Client"/><Arrow label="Hello"/><Node label="Server" tone="accent"/></Row></Column></UI>', true],
    ['<UI><Grid columns="2"><Text value="Go"/><Bar label="Speed" value="8" max="10" tone="success"/><Text value="Rust"/><Bar label="Safety" value="95"/></Grid></UI>', true],
    ['<UI><Bar label="Over" value="11" max="10"/></UI>', false],
    ['<UI><Bar label="Huge" value="9007199254740993" max="9007199254740993"/></UI>', false],
    [`<UI><Column>${'<Text value="x"/>'.repeat(127)}</Column></UI>`, true],
    [`<UI><Column>${'<Text value="x"/>'.repeat(128)}</Column></UI>`, false],
    ['<UI><Sequence actors="Client|Server"><Message from="Client" to="Server" label="Hello"/><Message from="Server" to="Client"/></Sequence></UI>', true],
    ['<UI><Sequence actors="Client|Server"><Message from="Client" to="Proxy"/></Sequence></UI>', false],
    ['<UI><Column><Message from="A" to="B"/></Column></UI>', false],
    ['<UI><Sequence actors="A|B"><Text value="x"/></Sequence></UI>', false],
    ['<UI><Commits branches="main|feature"><Commit label="A" branch="main"/><Commit label="C\'" branch="feature" tone="success"/></Commits></UI>', true],
    ['<UI><Commits branches="main"><Commit label="A" branch="dev"/></Commits></UI>', false],
    ['<UI><Grid columns="2"><Text value=""/><Text value="Go" tone="strong"/></Grid></UI>', true],
    ['<UI><Card title="Before"><Row><Node label="A"/></Row></UI>', false],
    ['<UI><Row><Node label="A"/></Column></UI>', false],
    ['<UI><Row/></UI>', false],
    ['<UI><Slider label="Size" min="1" max="8" value="3"/></UI>', false],
    ['<UI><Row><Row><Row><Row><Row><Node label="deep"/></Row></Row></Row></Row></Row></UI>', false],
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
