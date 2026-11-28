/**
 * Remote Managed Settings compatibility boundary.
 *
 * Remote enterprise managed settings are disabled in Noa. All lifecycle
 * functions are no-ops and eligibility always resolves to false.
 */

import type { SettingsJson } from '../../utils/settings/types.js'

export function initializeRemoteManagedSettingsLoadingPromise(): void {}

export function computeChecksumFromSettings(_settings: SettingsJson): string {
  return ''
}

export function isEligibleForRemoteManagedSettings(): boolean {
  return false
}

export async function waitForRemoteManagedSettingsToLoad(): Promise<void> {}

export async function clearRemoteManagedSettingsCache(): Promise<void> {}

export async function loadRemoteManagedSettings(): Promise<void> {}

export async function refreshRemoteManagedSettings(): Promise<void> {}

export function startBackgroundPolling(): void {}

export function stopBackgroundPolling(): void {}
