/**
 * Native binary release download stub.
 *
 * Noa distributes releases via install.sh and GitHub Releases rather than
 * upstream GCS/Artifactory buckets.
 */

const UNSUPPORTED_MESSAGE =
  'Native binary releases are not hosted on Anthropic GCS for Noa Claude; update via install.sh or your package manager.'

export async function getLatestVersion(
  _channel?: string,
  _bucket?: string,
  _timeoutMs?: number,
): Promise<never> {
  throw new Error(UNSUPPORTED_MESSAGE)
}

export async function downloadVersion(
  _version: string,
  _destPath: string,
  _bucket?: string,
): Promise<never> {
  throw new Error(UNSUPPORTED_MESSAGE)
}
