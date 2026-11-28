export function isBridgeEnabled(): boolean {
  return false
}

export function isEnvLessBridgeEnabled(): boolean {
  return false
}

export function isCcrMirrorEnabled(): boolean {
  return false
}

export function getCcrAutoConnectDefault(): boolean {
  return false
}

export function checkBridgeMinVersion(): string | null {
  return null
}

export async function getBridgeDisabledReason(): Promise<string> {
  return 'Remote Control is not available in this build.'
}
