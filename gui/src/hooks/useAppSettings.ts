import { useEffect, useState } from "react"
import type { AppSettings } from "../types"
import { migrateAppearance } from "../lib/appearanceMigration"
import { defaultSettings } from "../theme/settings"
import { configureStreamSound } from "../lib/streamSound"
import { SHORTCUT_IDS, findShortcutConflict, isBinding, type ShortcutBindings } from "../lib/shortcuts"
import { readJsonStorage, writeStorage } from "../lib/storage"

// Keep only known shortcut ids with well-formed bindings; anything else would break the keydown matcher.
function validBindings(raw: unknown): Partial<ShortcutBindings> {
  if (!raw || typeof raw !== "object") return {}
  const valid = Object.entries(raw).filter(([id, value]) => (SHORTCUT_IDS as readonly string[]).includes(id) && isBinding(value))
  return Object.fromEntries(valid) as Partial<ShortcutBindings>
}

function readShortcuts(): ShortcutBindings {
  const stored = validBindings(readJsonStorage<unknown>("noa-agent.shortcuts", {}))
  const bindings = { ...defaultSettings.shortcuts, ...stored }
  // A default added after the user bound the same keys to another action stays unbound.
  for (const id of SHORTCUT_IDS) {
    const conflict = id in stored ? null : findShortcutConflict(bindings, id, bindings[id])
    if (conflict && conflict in stored) bindings[id] = ""
  }
  return bindings
}

function loadSettings(): AppSettings {
  const appearance = readJsonStorage<Record<string, unknown>>("noa-agent.appearance", {})
  if (appearance.maxWidth === 880) appearance.maxWidth = defaultSettings.appearance.maxWidth
  const agent = { ...defaultSettings.agent, ...readJsonStorage<Record<string, unknown>>("noa-agent.agent", {}) } as AppSettings["agent"] & { defaultPermissionMode?: string }
  // Superseded by permissionDefault. A stored "default" was the old initial value, so only explicit choices carry over.
  if (agent.defaultPermissionMode && ["acceptEdits", "plan", "auto"].includes(agent.defaultPermissionMode)) {
    agent.permissionDefault = agent.defaultPermissionMode as AppSettings["agent"]["permissionDefault"]
  }
  delete agent.defaultPermissionMode
  return {
    ...defaultSettings,
    appearance: {
      ...defaultSettings.appearance,
      ...migrateAppearance(appearance),
    },
    agent,
    composer: { ...defaultSettings.composer, ...readJsonStorage("noa-agent.composer", {}) },
    terminal: { ...defaultSettings.terminal, ...readJsonStorage("noa-agent.terminal", {}) },
    notifications: { ...defaultSettings.notifications, ...readJsonStorage("noa-agent.notifications", {}) },
    personal: { ...defaultSettings.personal, ...readJsonStorage("noa-agent.personal", {}) },
    shortcuts: readShortcuts(),
  }
}

// GUI preferences, read once from browser storage and written back on every change.
export function useAppSettings() {
  const [settings, setSettings] = useState(loadSettings)
  useEffect(() => {
    writeStorage("noa-agent.appearance", JSON.stringify(settings.appearance))
    writeStorage("noa-agent.agent", JSON.stringify(settings.agent))
    writeStorage("noa-agent.composer", JSON.stringify(settings.composer))
    writeStorage("noa-agent.terminal", JSON.stringify(settings.terminal))
    writeStorage("noa-agent.notifications", JSON.stringify(settings.notifications))
    writeStorage("noa-agent.personal", JSON.stringify(settings.personal))
    writeStorage("noa-agent.shortcuts", JSON.stringify(settings.shortcuts))
  }, [settings])
  // The desktop main process decides when to notify, so it needs the current choices.
  useEffect(() => {
    window.noaDesktop?.notifications?.configure(settings.notifications).catch(() => undefined)
  }, [settings.notifications])
  useEffect(() => configureStreamSound(settings.composer.streamSound), [settings.composer.streamSound])
  return [settings, setSettings] as const
}
