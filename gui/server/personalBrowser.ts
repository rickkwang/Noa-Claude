// In-process SDK MCP server letting Personal Agent control Noa's built-in isolated Browser panel.
import { callHostBridge, isHostBridgeConnected } from "./hostBridge"
import { isPersonalCwd } from "./personal"
import { allowBrowserSite, readBrowserSites } from "./personalConnectors"
import { registerSessionToolProvider, type ApproveAction } from "./agents"

const SERVER = "personal_browser"

const BROWSER_PROMPT = `# Built-in Personal Browser
You have direct access to the user's built-in isolated Browser panel via the \`personal_browser\` tools:
- \`browser_open\`: open or navigate to an HTTP/HTTPS URL in the right-side Browser panel (keeps the user's persisted Personal sign-ins).
- \`browser_snapshot\`: read the current page's title, URL, readable text, and indexed interactive elements (\`e1\`, \`e2\`, ...).
- \`browser_interact\`: click an element by ref, type into an input, scroll, or go back/reload.
- \`browser_screenshot\`: capture a visual screenshot of the current page when layout or visual details matter.
- \`browser_logins\` / \`browser_sign_in\`: list the sites the user saved logins for, and sign in on the open sign-in page with one. You never see the passwords.
Prefer \`browser_snapshot\` before clicking or typing so you always use fresh element refs. Ask the user to review and submit forms directly in the browser; signing in with a saved login is the exception. When a page needs a login that is not saved, ask the user to sign in in the browser themselves.`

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
    description: "Click an element, fill an input, scroll, or navigate back/reload. The user submits forms directly in the browser.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
        action: { enum: ["click", "type", "scroll", "back", "reload"], description: "Action to perform" },
        ref: { type: "string", description: "Element ref from browser_snapshot (e.g. e1) for click or type" },
        text: { type: "string", description: "Text to type when action is type" },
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
  {
    name: "browser_logins",
    description: "List the websites the user saved logins for (site and username only; passwords are never shown).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_sign_in",
    description: "Sign in on the open sign-in page with a saved login: fills the username and password and submits. The tab must already be on the login's site.",
    inputSchema: {
      type: "object",
      properties: {
        loginId: { type: "string", description: "Login ID from browser_logins" },
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
      },
      required: ["loginId"],
    },
  },
]

type LoginSummary = { id: string; origin: string; username: string; mode: "auto" | "ask" }

async function callBrowserTool(cwd: string, name: string, args: Record<string, unknown>, approve: ApproveAction) {
  if (!isHostBridgeConnected()) {
    return {
      content: [{ type: "text", text: "Noa's desktop browser panel is not available in this session." }],
      isError: true,
    }
  }
  if (name === "browser_open") {
    // A URL can carry private context out, so a site opens without asking only after "Always allow".
    const target = URL.parse(String(args.url))
    if (target?.protocol !== "http:" && target?.protocol !== "https:") throw new Error("Enter a full HTTP or HTTPS URL.")
    if (!readBrowserSites().includes(target.origin)) {
      const { remember } = await approve(`Open a page on ${target.host}?`, { url: args.url }, { readOnly: true, remember: true })
      if (remember) allowBrowserSite(target.origin)
    }
    const result = await callHostBridge<{ tabId: string; url: string; title: string }>("browser.open", { cwd, url: args.url, tabId: args.tabId })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_snapshot") {
    const result = await callHostBridge<Record<string, unknown>>("browser.snapshot", { cwd, tabId: args.tabId })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_interact") {
    if (args.submit === true) throw new Error("Review and submit this form directly in the browser.")
    let target = { cwd, tabId: args.tabId, action: args.action, deltaY: args.deltaY }
    let approvalId: string | undefined
    if (args.action === "click" || args.action === "type") {
      approvalId = crypto.randomUUID()
      const prepared = await callHostBridge<{ tabId: string; url: string; target: unknown }>("browser.prepare", {
        ...target, approvalId, ref: args.ref, text: args.text,
      })
      target = { ...target, tabId: prepared.tabId }
      try {
        await approve(args.action === "click" ? "Click an element in the browser?" : "Enter text in the browser?", {
          page: prepared.url, target: prepared.target, ...(args.action === "type" && { content: args.text }),
        })
      } catch (error) {
        void callHostBridge("browser.cancel", { ...target, approvalId }).catch(() => {})
        throw error
      }
    }
    const result = await callHostBridge<Record<string, unknown>>("browser.interact", { ...target, approvalId })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_logins") {
    const { logins } = await callHostBridge<{ logins: LoginSummary[] }>("logins.list", { cwd })
    return { content: [{ type: "text", text: JSON.stringify(logins.map(({ id, origin, username }) => ({ id, site: origin, username })), null, 2) }] }
  }
  if (name === "browser_sign_in") {
    const { logins } = await callHostBridge<{ logins: LoginSummary[] }>("logins.list", { cwd })
    const login = logins.find((item) => item.id === args.loginId)
    if (!login) throw new Error("No saved login has this ID. Call browser_logins first.")
    // "Use automatically" logins still pass the gate, which refuses them in Plan mode.
    const { remember } = await approve(`Sign in to ${new URL(login.origin).host}${login.username ? ` as ${login.username}` : ""}?`, { site: login.origin, username: login.username }, { remember: login.mode === "ask", preapproved: login.mode === "auto" })
    if (remember) await callHostBridge("logins.allow", { cwd, id: login.id })
    const result = await callHostBridge<Record<string, unknown>>("browser.login", { cwd, tabId: args.tabId, loginId: login.id })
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
      mcp: async (message, approve) => {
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
            const result = await callBrowserTool(cwd, String(message.params?.name), (message.params?.arguments ?? {}) as Record<string, unknown>, approve)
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
