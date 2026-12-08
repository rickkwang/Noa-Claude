// @ts-nocheck
// Leaf config module — intentionally minimal imports so UI components
// can read the auto-dream enabled state without dragging in the forked
// agent / task registry / message builder chain that autoDream.ts pulls in.

import { getInitialSettings } from '../../utils/settings/settings.js'

/**
 * Whether background memory consolidation should run. Defaults to enabled;
 * users can disable it via `autoDreamEnabled: false` in settings.json or `/memory`.
 */
export function isAutoDreamEnabled(): boolean {
  const setting = getInitialSettings().autoDreamEnabled
  if (setting !== undefined) return setting
  return true
}

/**
 * Optional model override for the auto-dream forked agent. Returns undefined
 * to mean "inherit parent's mainLoopModel" (the historical default).
 *
 * Resolution order: settings.autoDreamModel → tengu_onyx_plover.model → undefined.
 * Default is undefined rather than 'haiku' because noa supports multiple
 * provider backends (MiniMax / Bedrock / Vertex / Foundry) where Anthropic
 * aliases may not resolve. Users opt in via settings.json when they know
 * their provider accepts the alias.
 */
export function getAutoDreamModel(): string | undefined {
  const setting = getInitialSettings().autoDreamModel
  if (typeof setting === 'string' && setting.length > 0) return setting
  const gb = (null as { model?: unknown } | null)
  if (typeof gb?.model === 'string' && gb.model.length > 0) return gb.model
  return undefined
}

// True while a dream consolidation fork is actively modifying the memory dir.
// Kept in this leaf module so extractMemories can read it without a cycle.
let dreamInProgress = false

export function isAutoDreamRunning(): boolean {
  return dreamInProgress
}

export function setAutoDreamRunning(running: boolean): void {
  dreamInProgress = running
}
