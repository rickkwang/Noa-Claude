// @ts-nocheck
import { readFile, realpath } from 'fs/promises'
import { homedir } from 'os'
import { delimiter, join, posix, win32 } from 'path'
import {
  formatAutoUpdaterDisabledReason,
  getAutoUpdaterDisabledReason,
} from './config.js'
import { isInBundledMode } from './bundledMode.js'
import { getCwd } from './cwd.js'
import { getOwnInstallRoot } from './distribution.js'
import { getPlatform } from './platform.js'
import { getRipgrepStatus } from './ripgrep.js'
import {
  SandboxManager,
  getAmbiguousDomainWarnings,
  getSandboxRuntimeCompatibility,
} from './sandbox/sandbox-adapter.js'
import { getManagedFilePath } from './settings/managedPath.js'
import { CUSTOMIZATION_SURFACES } from './settings/types.js'
import { getQuerySourceForREPL } from './promptCategory.js'
import { getShellType } from './localInstaller.js'
import { getShellConfigPaths } from './shellConfig.js'
import { jsonParse } from './slowOperations.js'
import { getPromptCache1hDiagnostic } from './promptCache1h.js'

/**
 * curl: the copy install.sh placed (getOwnInstallRoot). development: a
 * NODE_ENV=development run. source: anything else, e.g. a checkout's dist/.
 */
export type InstallationType = 'curl' | 'source' | 'development'

export type DiagnosticInfo = {
  installationType: InstallationType
  version: string
  installationPath: string
  invokedBinary: string
  autoUpdates: string
  warnings: Array<{ issue: string; fix: string }>
  ripgrepStatus: {
    working: boolean
    mode: 'system' | 'builtin' | 'embedded'
    systemPath: string | null
  }
}

export async function getCurrentInstallationType(): Promise<InstallationType> {
  if (process.env.NODE_ENV === 'development') {
    return 'development'
  }
  return getOwnInstallRoot() ? 'curl' : 'source'
}

async function getInstallationPath(type: InstallationType): Promise<string> {
  if (type === 'development') {
    return getCwd()
  }
  if (type === 'curl') {
    return getOwnInstallRoot()!
  }
  const invoked = getInvokedBinary()
  try {
    return await realpath(invoked)
  } catch {
    return invoked
  }
}

export function getInvokedBinary(): string {
  // A compiled binary's argv[1] is its embedded entry, not a file on disk.
  return (
    (isInBundledMode() ? process.execPath : process.argv[1]) || 'unknown'
  )
}

function isUserBinInPath(): boolean {
  const toPosix = (dir: string) =>
    getPlatform() === 'windows' ? dir.split(win32.sep).join(posix.sep) : dir
  const localBinPath = toPosix(join(homedir(), '.local', 'bin'))
  // Handle unexpanded forms and trailing slashes users may have in PATH.
  return (process.env.PATH || '').split(delimiter).some(dir => {
    const trimmedDir = toPosix(dir).replace(/\/+$/, '')
    const trimmedRawDir = dir.replace(/[/\\]+$/, '')
    return (
      trimmedDir === localBinPath ||
      trimmedRawDir === '~/.local/bin' ||
      trimmedRawDir === '$HOME/.local/bin'
    )
  })
}

async function detectConfigurationIssues(
  type: InstallationType,
): Promise<Array<{ issue: string; fix: string }>> {
  const warnings: Array<{ issue: string; fix: string }> = []

  // Managed-settings forwards-compat: the schema preprocess silently drops
  // unknown strictPluginOnlyCustomization surface names so one future enum
  // value doesn't null out the entire policy file (settings.ts:101). But
  // admins should KNOW — read the raw file and diff. Runs for every
  // installation type: this is config correctness, not an install-path check.
  try {
    const raw = await readFile(
      join(getManagedFilePath(), 'managed-settings.json'),
      'utf-8',
    )
    const parsed: unknown = jsonParse(raw)
    const field =
      parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>).strictPluginOnlyCustomization
        : undefined
    if (field !== undefined && typeof field !== 'boolean') {
      if (!Array.isArray(field)) {
        // .catch(undefined) in the schema silently drops this, so the rest
        // of managed settings survive — but the admin typed something
        // wrong (an object, a string, etc.).
        warnings.push({
          issue: `managed-settings.json: strictPluginOnlyCustomization has an invalid value (expected true or an array, got ${typeof field})`,
          fix: `The field is silently ignored (schema .catch rescues it). Set it to true, or an array of: ${CUSTOMIZATION_SURFACES.join(', ')}.`,
        })
      } else {
        const unknown = field.filter(
          x =>
            typeof x === 'string' &&
            !(CUSTOMIZATION_SURFACES as readonly string[]).includes(x),
        )
        if (unknown.length > 0) {
          warnings.push({
            issue: `managed-settings.json: strictPluginOnlyCustomization has ${unknown.length} value(s) this client doesn't recognize: ${unknown.map(String).join(', ')}`,
            fix: `These are silently ignored (forwards-compat). Known surfaces for this version: ${CUSTOMIZATION_SURFACES.join(', ')}. Either remove them, or this client is older than the managed-settings intended.`,
          })
        }
      }
    }
  } catch {
    // ENOENT (no managed settings) / parse error — not this check's concern.
    // Parse errors are surfaced by the settings loader itself.
  }

  // install.sh links ~/.local/bin/noa and only warns when that dir is off PATH.
  if (type === 'curl' && !isUserBinInPath()) {
    const configFile =
      getShellConfigPaths()[getShellType() as keyof ReturnType<typeof getShellConfigPaths>]
    const displayPath = configFile
      ? configFile.replace(homedir(), '~')
      : 'your shell config file'
    warnings.push({
      issue: 'Noa Claude is installed but ~/.local/bin is not in your PATH',
      fix: `Run: echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${displayPath} then open a new terminal or run: source ${displayPath}`,
    })
  }

  return warnings
}

export function detectLinuxGlobPatternWarnings(): Array<{
  issue: string
  fix: string
}> {
  if (getPlatform() !== 'linux') {
    return []
  }

  const warnings: Array<{ issue: string; fix: string }> = []
  const globPatterns = SandboxManager.getLinuxGlobPatternWarnings()

  if (globPatterns.length > 0) {
    // Show first 3 patterns, then indicate if there are more
    const displayPatterns = globPatterns.slice(0, 3).join(', ')
    const remaining = globPatterns.length - 3
    const patternList =
      remaining > 0 ? `${displayPatterns} (${remaining} more)` : displayPatterns

    warnings.push({
      issue: `Glob patterns in sandbox permission rules are not fully supported on Linux`,
      fix: `Found ${globPatterns.length} pattern(s): ${patternList}. On Linux, glob patterns in Edit/Read rules will be ignored.`,
    })
  }

  return warnings
}

/**
 * Report unbracketed IPv6 spellings in the sandbox network domain lists. The
 * sandbox matcher reads such entries as a single address and never splits a
 * port, so they can silently never match — advisory-but-actionable rather
 * than an error.
 */
export function detectAmbiguousDomainWarnings(): Array<{
  issue: string
  fix: string
}> {
  return getAmbiguousDomainWarnings().map(warning => ({
    issue: `Unbracketed IPv6 literal "${String(warning.invalidValue)}" in ${warning.path} (${warning.file})`,
    fix: `The sandbox reads it as a single address and never splits a port, so it may never match. ${warning.suggestion ?? ''}`.trim(),
  }))
}

export async function getDoctorDiagnostic(): Promise<DiagnosticInfo> {
  const installationType = await getCurrentInstallationType()
  const version =
    typeof MACRO !== 'undefined' && MACRO.VERSION ? MACRO.VERSION : 'unknown'
  const installationPath = await getInstallationPath(installationType)
  const invokedBinary = getInvokedBinary()
  const warnings = await detectConfigurationIssues(installationType)
  const promptCacheDiag = getPromptCache1hDiagnostic(getQuerySourceForREPL())

  // Note: allowlist-driven warnings are intentionally suppressed here: the
  // 1h-cache allowlist is a feature gate end users can't change, so surfacing
  // it only produces actionless noise.

  if (promptCacheDiag.reason === 'prompt_caching_disabled') {
    warnings.push({
      issue:
        'Prompt cache 1h is disabled by environment/model switch; requests will fall back to 5m TTL',
      fix: 'Unset DISABLE_PROMPT_CACHING* environment variables if this is unintended.',
    })
  }

  // Add glob pattern warnings for Linux sandboxing
  warnings.push(...detectLinuxGlobPatternWarnings())

  // Add ambiguous IPv6 spellings in sandbox network domain lists
  warnings.push(...detectAmbiguousDomainWarnings())

  // Get ripgrep status and configuration
  const ripgrepStatusRaw = getRipgrepStatus()

  // Provide simple ripgrep status info
  const ripgrepStatus = {
    working: ripgrepStatusRaw.working ?? true, // Assume working if not yet tested
    mode: ripgrepStatusRaw.mode,
    systemPath:
      ripgrepStatusRaw.mode === 'system' ? ripgrepStatusRaw.path : null,
  }

  const sandboxRuntimeCompatibility = getSandboxRuntimeCompatibility()
  const sandboxEnabled = SandboxManager.isSandboxEnabledInSettings()
  if (!sandboxRuntimeCompatibility.compatible && sandboxEnabled) {
    warnings.push({
      issue: `sandbox runtime${sandboxRuntimeCompatibility.version ? ` v${sandboxRuntimeCompatibility.version}` : ''} is missing ${sandboxRuntimeCompatibility.missingMethods.length} expected methods`,
      fix: `Compatibility fallbacks are active. Align @anthropic-ai/sandbox-runtime with this build, or keep the adapter fallback layer in place. Missing: ${sandboxRuntimeCompatibility.missingMethods.join(', ')}`,
    })
  }

  const reason = getAutoUpdaterDisabledReason()
  return {
    installationType,
    version,
    installationPath,
    invokedBinary,
    autoUpdates: reason
      ? `disabled (${formatAutoUpdaterDisabledReason(reason)})`
      : 'enabled',
    warnings,
    ripgrepStatus,
  }
}
