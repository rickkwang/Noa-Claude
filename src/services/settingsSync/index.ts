/**
 * Settings Sync compatibility boundary.
 *
 * Remote user settings synchronization is disabled in Noa.
 */

export async function uploadUserSettingsInBackground(): Promise<void> {}

export function _resetDownloadPromiseForTesting(): void {}

export async function downloadUserSettings(): Promise<boolean> {
  return false
}

export async function redownloadUserSettings(): Promise<boolean> {
  return false
}
