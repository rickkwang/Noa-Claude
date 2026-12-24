import type { SlashCommand } from "./protocol"

export type GuiCommandAction =
  | "new"
  | "resume"
  | "model"
  | "provider"
  | "effort"
  | "permissions"
  | "plan"
  | "settings"
  | "context"
  | "status"
  | "usage"
  | "stats"
  | "theme"
  | "output-style"
  | "advisor"
  | "rewind"
  | "memory"
  | "rename"
  | "copy"
  | "diff"
  | "mcp"
  | "hooks"
  | "plugin"
  | "skills"
  | "help"
  | "stop"
  | "reload"
  | "login"
  | "btw"
  | "fork"
export interface ComposerCommand extends SlashCommand {
  group: string
  action?: GuiCommandAction
  value?: string
  active?: boolean
  disabled?: boolean
}
const guiCommands: ComposerCommand[] = [
  {
    name: "new",
    aliases: ["clear", "reset"],
    description: "Start a new chat in this project",
    argumentHint: "",
    action: "new",
    group: "Commands",
  },
  {
    name: "resume",
    description: "Find and reopen a previous chat",
    argumentHint: "",
    action: "resume",
    group: "Commands",
  },
  {
    name: "model",
    description: "Choose the model for this chat",
    argumentHint: "[model]",
    action: "model",
    group: "Commands",
  },
  {
    name: "effort",
    description: "Choose reasoning effort",
    argumentHint: "[level]",
    action: "effort",
    group: "Commands",
  },
  {
    name: "permissions",
    description: "Choose how Noa approves actions",
    argumentHint: "[mode]",
    action: "permissions",
    group: "Commands",
  },
  { name: "plan", description: "Switch to plan mode", argumentHint: "", action: "plan", group: "Commands" },
  {
    name: "config",
    aliases: ["settings"],
    description: "Open Noa settings",
    argumentHint: "",
    action: "settings",
    group: "Commands",
  },
  { name: "context", description: "Show current context usage", argumentHint: "", action: "context", group: "Commands" },
  { name: "status", description: "Show this session's model, folder, usage and account", argumentHint: "", action: "status", group: "Commands" },
  { name: "usage", aliases: ["cost"], description: "Show plan usage and rate limits", argumentHint: "", action: "usage", group: "Commands" },
  { name: "stats", description: "Show your activity heatmap and usage stats", argumentHint: "", action: "stats", group: "Commands" },
  { name: "theme", description: "Set the appearance (system, light, or dark)", argumentHint: "[system|light|dark]", action: "theme", group: "Commands" },
  { name: "output-style", description: "Choose how Noa writes its replies", argumentHint: "[style]", action: "output-style", group: "Commands" },
  { name: "advisor", description: "Let Noa consult a stronger model at key moments", argumentHint: "[model|off]", action: "advisor", group: "Commands" },
  { name: "rewind", description: "Restore the session to an earlier message", argumentHint: "", action: "rewind", group: "Commands" },
  { name: "memory", description: "Open the memory files this session loaded", argumentHint: "", action: "memory", group: "Commands" },
  { name: "rename", aliases: ["name"], description: "Rename this session", argumentHint: "[new title]", action: "rename", group: "Commands" },
  { name: "copy", description: "Copy Noa's latest reply, or /copy 2 or higher for an earlier one", argumentHint: "[N]", action: "copy", group: "Commands" },
  { name: "diff", description: "Show this session's changes", argumentHint: "", action: "diff", group: "Commands" },
  { name: "mcp", description: "Manage MCP servers", argumentHint: "", action: "mcp", group: "Commands" },
  { name: "hooks", description: "Manage hooks", argumentHint: "", action: "hooks", group: "Commands" },
  { name: "plugin", aliases: ["plugins", "marketplace"], description: "Browse skills, plugins and connectors", argumentHint: "", action: "plugin", group: "Commands" },
  { name: "skills", description: "Browse available skills", argumentHint: "", action: "skills", group: "Commands" },
  { name: "help", description: "Browse all commands and skills", argumentHint: "", action: "help", group: "Commands" },
  {
    name: "stop",
    description: "Stop the current turn and pause queued messages",
    argumentHint: "",
    action: "stop",
    group: "Commands",
  },
  {
    name: "reload-plugins",
    description: "Reload plugins and refresh available skills",
    argumentHint: "",
    action: "reload",
    group: "Commands",
  },
  { name: "login", description: "Sign in with your Claude account", argumentHint: "", action: "login", group: "Commands" },
  { name: "btw", description: "Ask in a side chat that continues from here, without adding to the session", argumentHint: "[question]", action: "btw", group: "Commands" },
  { name: "fork", description: "Branch this conversation; in a project thread, ask the coordinator for a new thread from it", argumentHint: "[direction]", action: "fork", group: "Commands" },
]
// GUI commands that only make sense in a Coding project, hidden from Personal Agent's composer menu.
// The CLI sends a Personal chat only the commands a personal assistant can run, so no CLI names belong here.
const PERSONAL_HIDDEN_COMMANDS = new Set([
  "advisor",
  "diff",
  "fork",
  "hooks",
  "memory",
  "plugin",
  "rewind",
  "permissions",
  "plan",
  "reload-plugins",
])

export function composerCommands(commands: SlashCommand[], personalMode = false): ComposerCommand[] {
  // /advisor sends the CLI's own command, which exists only for providers that accept an advisor, with the models it lists.
  const advisor = commands.find((cli) => cli.name === "advisor")
  const available = guiCommands.flatMap((command) => command.name !== "advisor" ? [command] : advisor ? [{ ...command, argumentHint: advisor.argumentHint }] : [])
  const baseGui = personalMode
    ? available
        .filter((command) => !PERSONAL_HIDDEN_COMMANDS.has(command.name))
        .map((command) => (command.name === "new" ? { ...command, description: "Start a new chat" } : command))
    : available
  const guiNames = new Set(baseGui.flatMap((command) => [command.name, ...(command.aliases ?? [])]))
  return [
    ...baseGui,
    ...commands
      .filter(
        (command) =>
          !guiNames.has(command.name) &&
          command.name !== "provider" &&
          !command.hidden &&
          command.type !== "local-jsx" &&
          !command.description.startsWith("(removed)"),
      )
      .map((command) => ({ ...command, group: command.type === "prompt" ? "Skills" : "Commands" })),
  ].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
}
export function isGuiCommand(name: string): boolean {
  return findComposerCommand(guiCommands, name)?.action !== undefined
}
export function findComposerCommand(commands: ComposerCommand[], name: string): ComposerCommand | undefined {
  const normalized = name.toLowerCase()
  return commands.find(
    (command) =>
      command.name.toLowerCase() === normalized || command.aliases?.some((alias) => alias.toLowerCase() === normalized),
  )
}
export function filterComposerCommands(commands: ComposerCommand[], query: string): ComposerCommand[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return commands
  const groupOrder = new Map<string, number>()
  commands.forEach((command) => {
    if (!groupOrder.has(command.group)) groupOrder.set(command.group, groupOrder.size)
  })
  return commands
    .map((command) => ({
      command,
      score: Math.max(...[command.name, command.value, ...(command.aliases ?? [])].map((value) => commandMatchScore(value, normalized))),
    }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        (groupOrder.get(a.command.group) ?? Number.MAX_SAFE_INTEGER) -
          (groupOrder.get(b.command.group) ?? Number.MAX_SAFE_INTEGER) ||
        b.score - a.score ||
        a.command.name.localeCompare(b.command.name),
    )
    .map(({ command }) => command)
}

function commandMatchScore(value: string | undefined, query: string): number {
  if (!value) return 0
  const text = value.toLowerCase()
  if (text.startsWith(query)) return 300 - text.length
  const substring = text.indexOf(query)
  if (substring >= 0) return 200 - substring - text.length
  let cursor = 0
  for (const character of text) {
    if (character === query[cursor]) cursor++
    if (cursor === query.length) return 100 - text.length
  }
  return 0
}

export function slashAtCaret(value: string, caret: number): {
  query: string
  argument?: string
  start: number
  end: number
} | undefined {
  const before = value.slice(0, caret)
  const match = before.match(/(?:^|\s)\/([^\s]*)(?:[ \t](.*))?$/)
  if (!match) return undefined
  const leading = /^\s/.test(match[0]) ? 1 : 0
  return {
    query: match[1] ?? "",
    argument: match[2],
    start: caret - match[0].length + leading,
    end: caret,
  }
}
