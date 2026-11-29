// In-process SDK MCP server letting Personal Agent control Noa's built-in isolated Browser panel.
import { callHostBridge, isHostBridgeConnected } from "./hostBridge"
import { isPersonalCwd } from "./personal"
import { registerSessionToolProvider } from "./agents"

const SERVER = "personal_browser"

const BROWSER_PROMPT = `# Built-in Personal Browser
You have direct access to the user's built-in isolated Browser panel via the \`personal_browser\` tools:
- \`browser_open\`: open or navigate to an HTTP/HTTPS URL in the right-side Browser panel (keeps the user's persisted Personal sign-ins).
- \`browser_snapshot\`: read the current page's title, URL, readable text, and indexed interactive elements (\`e1\`, \`e2\`, ...).
- \`browser_interact\`: click an element by ref, type into an input, scroll, or go back/reload.
- \`browser_screenshot\`: capture a visual screenshot of the current page when layout or visual details matter.
Prefer \`browser_snapshot\` before clicking or typing so you always use fresh element refs. Ask the user before submitting forms with irreversible side effects (payments, sending messages, deleting accounts).`

const TOOLS = [
  {
    name: "browser_open",
    description: "Open or navigate to an HTTP/HTTPS URL in Noa's built-in Personal Browser panel.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full HTTP or HTTPS URL to open" },
        tabId: { type: "string", description: "Optional existing browser tab ID to reuse" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_snapshot",
    description: "Read the current page title, URL, readable text, and indexed interactive elements (refs like e1, e2).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
      },
    },
  },
  {
    name: "browser_interact",
    description: "Interact with the current page: click a ref, type text into a ref, scroll, or navigate back/reload.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
        action: { enum: ["click", "type", "scroll", "back", "reload"], description: "Action to perform" },
        ref: { type: "string", description: "Element ref from browser_snapshot (e.g. e1) for click or type" },
        text: { type: "string", description: "Text to type when action is type" },
        submit: { type: "boolean", description: "Press Enter after typing (optional)" },
        deltaY: { type: "number", description: "Vertical scroll pixels when action is scroll (default 600)" },
      },
      required: ["action"],
    },
  },
  {
    name: "browser_screenshot",
    description: "Capture a visual JPEG screenshot of the current browser page.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
      },
    },
  },
]

async function callBrowserTool(cwd: string, name: string, args: Record<string, unknown>) {
  if (!isHostBridgeConnected()) {
    return {
      content: [{ type: "text", text: "Noa's desktop browser panel is not available in this session." }],
      isError: true,
    }
  }
  if (name === "browser_open") {
    const result = await callHostBridge<{ tabId: string; url: string; title: string }>("browser.open", { cwd, url: args.url, tabId: args.tabId })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_snapshot") {
    const result = await callHostBridge<Record<string, unknown>>("browser.snapshot", { cwd, tabId: args.tabId })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_interact") {
    const result = await callHostBridge<Record<string, unknown>>("browser.interact", {
      cwd,
      tabId: args.tabId,
      action: args.action,
      ref: args.ref,
      text: args.text,
      submit: args.submit,
      deltaY: args.deltaY,
    })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_screenshot") {
    const result = await callHostBridge<{ mimeType: string; data: string; url?: string; title?: string }>("browser.screenshot", { cwd, tabId: args.tabId })
    return {
      content: [
        { type: "text", text: `Screenshot of ${result.title || result.url || "page"}` },
        { type: "image", mimeType: result.mimeType, data: result.data },
      ],
    }
  }
  return { content: [{ type: "text", text: `Unknown browser tool: ${name}` }], isError: true }
}

export function initPersonalBrowser(): void {
  registerSessionToolProvider((cwd) => {
    if (!isPersonalCwd(cwd)) return undefined
    return {
      server: SERVER,
      appendSystemPrompt: BROWSER_PROMPT,
      mcp: async (message) => {
        const id = message.id ?? 0
        if (message.id === undefined) return { jsonrpc: "2.0", id: 0, result: {} }
        if (message.method === "initialize") {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: SERVER, version: "1.0.0" },
            },
          }
        }
        if (message.method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } }
        if (message.method === "tools/call") {
          try {
            const result = await callBrowserTool(cwd, String(message.params?.name), (message.params?.arguments ?? {}) as Record<string, unknown>)
            return { jsonrpc: "2.0", id, result }
          } catch (error) {
            return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: (error as Error).message }], isError: true } }
          }
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${message.method}` } }
      },
    }
  })
}
