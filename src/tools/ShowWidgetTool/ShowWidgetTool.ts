import { compileVisual, isNativeVisual } from './visualProgram.js'
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const SHOW_WIDGET_TOOL_NAME = 'ShowWidget'

const DESCRIPTION = `Show the user an inline visual (a chart, diagram, illustration or small interactive widget) that renders live in the chat while the code streams. Use it when a picture explains something better than prose or a table: numbers over time or across categories, an architecture or flow, a comparison, a process. Don't use it for plain text, for code the user should copy, or for files that belong in the project.

Prefer native widget_code: it styles itself, so write structure only. Use it for flows, sequences, before/after states, comparison tables, adjustable quantities, document changes and numeric trends. Write <UI>, then up to 128 components in display order, then </UI>. Row, Column, Card (optional title) and Grid (columns 2-6, filled row by row) contain other components, nest up to 4 deep and need closing tags; every other component is self-closing. Slider, Diff and Trend need unique IDs starting with a letter; other IDs are optional. Use quoted XML attributes and escape &, < and double quotes. Keep numbers and products within ±9007199254740991. No scripts, styles or expressions. Use only the needed components from these examples:
<UI><Sequence actors="Client|Server"><Message from="Client" to="Server" label="ClientHello"/><Message from="Server" to="Client" label="ServerHello"/></Sequence></UI>
Sequence draws a sequence diagram: actors separated by |, holding only self-closing Message elements with from, to and optional label; use it for protocols and request flows. Commits draws commit history in branch lanes: branches separated by |, holding only self-closing Commit elements (label, branch, optional sub and tone) listed oldest first; put two Commits in Cards for before/after history, e.g. <Commits branches="main|feature"><Commit label="A" branch="main"/><Commit label="B" branch="feature"/></Commits>. Node is a labeled box with optional sub text and tone (accent, success, warning, danger or muted). Arrow points right inside a Row and down elsewhere. Text takes tone strong or muted. Bar shows a labeled proportion: <Bar label="Speed" value="8" max="10" tone="success"/> (max defaults to 100, shown as a percent); for scores and comparisons, put several Bar components directly inside a Card or Column (there is no Bars container).
<UI><Grid columns="3"><Text value=""/><Text value="Go" tone="strong"/><Text value="Rust" tone="strong"/><Text value="Speed"/><Text value="Fast"/><Text value="Fastest"/></Grid></UI>
<UI><Row><Card title="Before"><Row><Node label="A"/><Arrow/><Node label="B"/></Row></Card><Card title="After"><Row><Node label="A"/><Arrow/><Node label="B2" tone="success"/></Row></Card></Row></UI>
<UI><Slider id="n" label="Servings" min="1" max="12" value="3"/><Metric id="flour" label="Flour" from="n" value="75" unit="g"/></UI>
Slider values are integers. Metric multiplies value by the earlier slider named in from, or shows value alone if from is omitted.
<UI><Text id="intro" value="Launch date"/><Diff id="change" before="Tuesday" after="Thursday"/></UI>
<UI><Trend id="sales" label="Sales" labels="Jan,Feb,Mar" values="3,7,5" unit="USD"/></UI>
Trend takes 2-100 comma-separated numbers and optional matching labels. Limit native visuals to 32K characters and 8K per component.

Use HTML only for what native components cannot show: formulas, free-form drawings, charts other than a trend, or library-driven visuals. Then widget_code is an HTML fragment, or a single <svg>, placed in a sandboxed frame about 680px wide (narrower in split view) inside a bordered card; its height follows the content.
- Visual only: write all explanation, headings and summaries as normal text outside the call. No titles or paragraphs inside the visual.
- Write markup first and <script> elements last: the fragment renders progressively as it streams, and scripts run only once the call is complete. Draw static content as markup, not from a script. Prefer inline style="..." over <style>, and keep any <style> short.
- No <html>, <head> or <body>, no wrapper with a background, no outer border or padding: the card provides them. Leave the background transparent.
- Flat: no gradients, shadows, blur or glow. Use solid fills and 1px or 0.5px borders.
- SVG: <svg width="100%" viewBox="0 0 680 H">, 680 units wide so one unit is about one pixel at desktop width; a wider viewBox shrinks everything, text included. Keep content within x=20..660; if it is narrower, center it rather than shrinking the viewBox. Set H to the bottom of the lowest element plus 20.
- Every SVG <text> carries a class: t (14px, primary), th (14px, weight 500, for node labels) or ts (12px, secondary, for subtitles and arrow labels). No other sizes. class="box" gives a neutral node (surface fill, border stroke) and class="arr" a connector line (muted, 1.5px); use rx="4" on boxes.
- Nothing may overlap: no text over text, lines or arrows, and no text past its box. Budget text width (a CJK character is about 1em, a Latin one about 0.6em at the class's size), size each box from its longest line, and keep at least 20px between boxes in a row. Start and end arrows at box edges and put their labels beside them in empty space. If a row doesn't fit, shrink boxes, cut words or wrap to a second row. For text-heavy layouts use HTML flex or grid, which wrap and size themselves.
- Color encodes meaning, not sequence: two or three ramps at most, gray for neutral nodes. Put c-purple, c-teal, c-coral, c-pink, c-gray, c-blue, c-green, c-amber or c-red on a shape, or on a <g> wrapping a shape and its text, to get a tinted fill, a matching stroke and readable text classes in both themes. Prefer purple, teal, coral and pink for categories; keep blue, green, amber and red for info, success, warning and error.
- HTML colors come from CSS variables, never hard-coded: --text-primary, --text-secondary, --text-muted, --text-accent, --surface-1 (page), --surface-2 (raised), --bg-neutral (gray tint), --border, --border-strong, --font-sans, --font-mono, --radius (8px). Data series use --series-1 to --series-8 in that order (in SVG: fill="var(--series-1)"; canvas libraries can't read CSS variables, so read them with getComputedStyle).
- Type: text inherits the chat font and size. Headings h1 22px, h2 18px, h3 16px. Two weights only, 400 and 500. Sentence case, no bold mid-sentence, no text below 11px. Cards use 12px corners, controls var(--radius).
- No emoji, no position: fixed, no nested scrolling, and no tabs or hidden sections while streaming.
- There is no network access except <script src> from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com with an exact version. No fetch, forms, storage, or external images and fonts.
- Label chart axes and units.

Once the call succeeds, don't repeat its content in text, only add what it doesn't show.`

const inputSchema = lazySchema(() =>
  z.strictObject({
    title: z
      .string()
      .max(80)
      .describe('Short name of the visual, used as its accessible name and expanded-view title'),
    widget_code: z
      .string()
      .min(1)
      .describe('Native <UI> components, HTML fragment or <svg>; scripts last for HTML'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() => z.object({ title: z.string() }))
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

export const ShowWidgetTool = buildTool({
  name: SHOW_WIDGET_TOOL_NAME,
  searchHint: 'show an inline chart, diagram or interactive visual',
  maxResultSizeChars: 1_000,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return DESCRIPTION
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'Visual'
  },
  // Only a host that renders the widget opts in; the TUI cannot draw HTML.
  isEnabled() {
    return isEnvTruthy(process.env.NOA_CLAUDE_SHOW_WIDGET)
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  renderToolUseMessage(input) {
    return input.title ?? ''
  },
  async validateInput({ widget_code }) {
    const compiled = isNativeVisual(widget_code) ? compileVisual(widget_code, true) : undefined
    if (compiled?.invalid) {
      return {
        result: false,
        errorCode: 1,
        message: 'Invalid native visual. Retry with <UI> containing only Row, Column, Card, Grid, Sequence and Commits containers with closing tags, and self-closing Node, Arrow, Message, Commit, Bar, Text, Slider, Metric, Diff or Trend components. Check required and unique ids, XML escaping, nesting depth, numeric limits and references to earlier sliders. If the data cannot be represented exactly, answer in text.' + (compiled.problem ? ` First rejected tag: ${compiled.problem}` : ''),
      }
    }
    return { result: true }
  },
  async call(input) {
    return { data: { title: input.title } }
  },
  mapToolResultToToolResultBlockParam(_output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content:
        "The visual was submitted for display. Don't repeat its content in text.",
    }
  },
} satisfies ToolDef<InputSchema, Output>)
