// In-process SDK MCP server letting Personal Agent control Noa's built-in isolated Browser panel.
import { callHostBridge, isHostBridgeConnected } from "./hostBridge"
import { isPersonalCwd } from "./personal"
import { registerSessionToolProvider, type ApproveAction } from "./agents"
import { isWellKnownSite } from "./publicUrl"
import { allowInteractSite, readInteractSites, readWebAccess } from "./personalConnectors"

const SERVER = "personal_browser"

const BROWSER_PROMPT = `# Built-in Personal Browser
The \`personal_browser\` tools drive the user's built-in, isolated Browser panel.
Prefer \`browser_snapshot\` before clicking or typing so you always use fresh element refs. When the user needs to sign in (without a saved login), complete 2FA/CAPTCHA, or review and submit a form, call \`browser_wait_for_user\` to hand control over cleanly — once they finish and click continue, you will receive an updated snapshot automatically.`

const TOOLS = [
  {
    name: "browser_open",
    description: "Open or navigate to an HTTP/HTTPS URL in Noa's built-in Personal Browser panel. The panel keeps the user's persisted Personal sign-ins.",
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
    description: "Sign in on the open sign-in page with a saved login: fills the username and password and submits. The tab must already be on the login's site. You never see the password.",
    inputSchema: {
      type: "object",
      properties: {
        loginId: { type: "string", description: "Login ID from browser_logins" },
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
      },
      required: ["loginId"],
    },
  },
  {
    name: "browser_wait_for_user",
    description: "Pause and hand control of the built-in Personal Browser to the user so they can sign in, complete 2FA/CAPTCHA, or review and submit a form. Returns a fresh snapshot once the user clicks 'Done, continue'.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Short instruction telling the user what to finish in the browser (e.g. 'Sign in and complete 2FA', 'Review and submit the form')" },
        tabId: { type: "string", description: "Optional browser tab ID; defaults to the active Personal browser tab" },
      },
      required: ["reason"],
    },
  },
]

// A link can also act at once, such as a one-click unsubscribe, so these words in its label or address ask every time.
const ACTION_WORDS = "unsubscribe|log[ -]?out|log[ -]?off|sign[ -]?out|sign[ -]?off|opt[ -]?out|pay|buy|purchase|check[ -]?out|subscribe|donate|transfer|send|publish|share|reply|submit|confirm|delete|remove|cancel|authorize|allow|accept|agree|approve|reject|decline|renew|enable|disable|activate|deactivate|reset|revoke|upvote|downvote|follow|unfollow"
const ACTION_WORDS_ZH = "支付|付款|购买|下单|订阅|转账|发送|发布|发表|分享|回复|提交|确认|确定|删除|移除|取消|批准|拒绝|续订|续费|启用|停用|重置|关注|授权|允许|同意|退订|注销|退出"
const CONSEQUENTIAL_LABEL = new RegExp(`\\b(${ACTION_WORDS}|order|post)\\b|${ACTION_WORDS_ZH}`, "i")
// Addresses use "post" and "order" as plain nouns, as in /post/12.
const CONSEQUENTIAL_ADDRESS = new RegExp(`\\b(${ACTION_WORDS})\\b|${ACTION_WORDS_ZH}`, "i")
type PreparedTarget = { tag?: string; label?: string; name?: string; href?: string }

function actsByAddress(link: URL): boolean {
  let address: string
  try { address = decodeURIComponent(link.pathname + link.search) } catch { return true }
  // Split sign_out and signOut into words.
  return CONSEQUENTIAL_ADDRESS.test(address.replace(/[_+]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"))
}

// Page scripts can make any button send, pay or delete, so only a labeled link to another page of the same site counts as plain navigation.
function isPlainLink(page: URL, target: PreparedTarget | undefined): boolean {
  const link = target?.tag === "A" ? URL.parse(target.href ?? "") : undefined
  if (link?.origin !== page.origin) return false
  const text = [target?.label, target?.name].filter(Boolean).join("\n")
  return link.href.split("#")[0] !== page.href.split("#")[0] && !!text && !CONSEQUENTIAL_LABEL.test(text) && !actsByAddress(link)
}

type LoginSummary = { id: string; origin: string; username: string; mode: "auto" | "ask" }

async function callBrowserTool(cwd: string, name: string, args: Record<string, unknown>, approve: ApproveAction) {
  if (!isHostBridgeConnected()) {
    return {
      content: [{ type: "text", text: "Noa's desktop browser panel is not available in this session." }],
      isError: true,
    }
  }
  if (name === "browser_open") {
    // A URL can carry private context out, so opening one passes the web gate.
    const target = URL.parse(String(args.url))
    if (target?.protocol !== "http:" && target?.protocol !== "https:") throw new Error("Enter a full HTTP or HTTPS URL.")
    await approve(`Open a page on ${target.host}?`, { url: args.url }, { readOnly: true, webReadOrigin: target.origin, webReadUrl: target.href })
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
      const prepared = await callHostBridge<{ tabId: string; url: string; target: PreparedTarget }>("browser.prepare", {
        ...target, approvalId, ref: args.ref, text: args.text,
      })
      target = { ...target, tabId: prepared.tabId }
      try {
        const page = URL.parse(prepared.url)
        const site = page?.protocol === "https:" || page?.protocol === "http:" ? page : undefined
        const plainLink = args.action === "click" && !!site && isPlainLink(site, prepared.target)
        const rememberable = site && (args.action === "type" || plainLink) ? site : undefined
        // On large public sites a page's own link only opens another page, so the web pages setting covers it. Elsewhere
        // the user may be signed in to something a link can act on.
        const readsPage = plainLink && isWellKnownSite(site.hostname) && readWebAccess() === "allow"
        const { remember } = await approve(args.action === "click" ? "Click an element in the browser?" : "Enter text in the browser?", {
          page: prepared.url, target: prepared.target, ...(args.action === "type" && { content: args.text }),
        }, rememberable ? {
          preapproved: readsPage || readInteractSites().includes(rememberable.origin),
          askInBackground: true,
          remember: true,
          rememberLabel: `Always allow links and typing on ${rememberable.host}`,
        } : undefined)
        if (remember && rememberable) allowInteractSite(rememberable.origin)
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
    const { remember } = await approve(`Sign in to ${new URL(login.origin).host}${login.username ? ` as ${login.username}` : ""}?`, { site: login.origin, username: login.username }, { remember: login.mode === "ask", preapproved: login.mode === "auto", askInBackground: true })
    if (remember) await callHostBridge("logins.allow", { cwd, id: login.id })
    const result = await callHostBridge<Record<string, unknown>>("browser.login", { cwd, tabId: args.tabId, loginId: login.id })
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
  }
  if (name === "browser_wait_for_user") {
    const reason = typeof args.reason === "string" ? args.reason.trim() : ""
    if (!reason) throw new Error("reason is required.")
    const before = await callHostBridge<{ tabId?: string; url?: string; title?: string }>("browser.snapshot", { cwd, tabId: args.tabId })
    const tabId = typeof args.tabId === "string" ? args.tabId : before.tabId
    await approve(
      "Finish this step in the browser",
      { takeover: true, reason, ...(before.url ? { page: before.url } : {}), ...(before.title ? { title: before.title } : {}) },
      { readOnly: true },
    )
    let after: Record<string, unknown>
    try {
      after = await callHostBridge<Record<string, unknown>>("browser.snapshot", { cwd, tabId })
    } catch {
      after = await callHostBridge<Record<string, unknown>>("browser.snapshot", { cwd })
    }
    return { content: [{ type: "text", text: JSON.stringify({ ok: true, resumed: true, snapshot: after }, null, 2) }] }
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
