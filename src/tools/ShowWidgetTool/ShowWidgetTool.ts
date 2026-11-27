import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const SHOW_WIDGET_TOOL_NAME = 'ShowWidget'

const DESCRIPTION = `Show the user an inline visual (a chart, diagram, illustration or small interactive widget) that renders live in the chat while the code streams. Use it when a picture explains something better than prose or a table: numbers over time or across categories, an architecture or flow, a comparison, a process. Don't use it for plain text, for code the user should copy, or for files that belong in the project.

widget_code is an HTML fragment, or a single <svg>, placed in a sandboxed frame 550px wide (narrower in split view) inside a bordered card; its height follows the content.
- Visual only: write all explanation, headings and summaries as normal text outside the call. No titles or paragraphs inside the visual.
- Write markup first and <script> elements last: the fragment renders progressively as it streams, and scripts run only once the call is complete. Draw static content as markup, not from a script. Prefer inline style="..." over <style>, and keep any <style> short.
- No <html>, <head> or <body>, no wrapper with a background, no outer border or padding: the card provides them. Leave the background transparent.
- Flat: no gradients, shadows, blur or glow. Use solid fills and 1px or 0.5px borders.
- SVG: <svg width="100%" viewBox="0 0 550 H">, exactly 550 units wide so one unit is one pixel; a wider viewBox shrinks everything, text included. Keep content within x=20..530; if it is narrower, center it rather than shrinking the viewBox. Set H to the bottom of the lowest element plus 20.
- Every SVG <text> carries a class: t (14px, primary), th (14px, weight 500, for node labels) or ts (12px, secondary, for subtitles and arrow labels). No other sizes. class="box" gives a neutral node (surface fill, border stroke) and class="arr" a connector line (muted, 1.5px); use rx="4" on boxes.
- Nothing may overlap: no text over text, lines or arrows, and no text past its box. Budget text width (a CJK character is about 1em, a Latin one about 0.6em at the class's size), size each box from its longest line, and keep at least 20px between boxes in a row. Start and end arrows at box edges and put their labels beside them in empty space. If a row doesn't fit, shrink boxes, cut words or wrap to a second row. For text-heavy layouts use HTML flex or grid, which wrap and size themselves.
- Color encodes meaning, not sequence: two or three ramps at most, gray for neutral nodes. Put c-purple, c-teal, c-coral, c-pink, c-gray, c-blue, c-green, c-amber or c-red on a shape, or on a <g> wrapping a shape and its text, to get a tinted fill, a matching stroke and readable text classes in both themes. Prefer purple, teal, coral and pink for categories; keep blue, green, amber and red for info, success, warning and error.
- HTML colors come from CSS variables, never hard-coded: --text-primary, --text-secondary, --text-muted, --text-accent, --surface-1 (page), --surface-2 (raised), --bg-neutral (gray tint), --border, --border-strong, --font-sans, --font-mono, --radius (8px). Data series use --series-1 to --series-8 in that order (in SVG: fill="var(--series-1)"; canvas libraries can't read CSS variables, so read them with getComputedStyle).
- Type: text inherits the chat font and size. Headings h1 22px, h2 18px, h3 16px. Two weights only, 400 and 500. Sentence case, no bold mid-sentence, no text below 11px. Cards use 12px corners, controls var(--radius).
- No emoji, no position: fixed, no nested scrolling, and no tabs or hidden sections while streaming.
- There is no network access except <script src> from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com with an exact version. No fetch, forms, storage, or external images and fonts.
- Label chart axes and units.

Once the call returns, the visual is already on screen: don't repeat its content in text, only add what it doesn't show.`

const inputSchema = lazySchema(() =>
  z.strictObject({
    title: z
      .string()
      .max(80)
      .describe('Short name of the visual, used as its accessible name and expanded-view title'),
    widget_code: z
      .string()
      .min(1)
      .describe('HTML fragment or <svg> to render; scripts last'),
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
  async call(input) {
    return { data: { title: input.title } }
  },
  mapToolResultToToolResultBlockParam(_output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content:
        "The visual is rendered and shown to the user. Don't repeat its content in text.",
    }
  },
} satisfies ToolDef<InputSchema, Output>)
