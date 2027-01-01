/**
 * Adapter layer that wraps @anthropic-ai/sandbox-runtime with Claude CLI-specific integrations.
 * This file provides the bridge between the external sandbox-runtime package and Claude CLI's
 * settings system, tool integration, and additional features.
 */

import { createHash } from 'crypto'
import type {
  FsReadRestrictionConfig,
  FsWriteRestrictionConfig,
  IgnoreViolationsConfig,
  NetworkHostPattern,
  NetworkRestrictionConfig,
  SandboxAskCallback,
  SandboxDependencyCheck,
  SandboxRuntimeConfig,
  SandboxViolationEvent,
} from '@anthropic-ai/sandbox-runtime'
import {
  SandboxManager as BaseSandboxManager,
  SandboxRuntimeConfigSchema,
  SandboxViolationStore,
} from '@anthropic-ai/sandbox-runtime'
import {
  globBaseDirIsRoot,
  globPatternBaseDir,
  normalizePathForSandbox,
  walkGlobPattern,
} from '@anthropic-ai/sandbox-runtime/dist/sandbox/sandbox-utils.js'
import { EventEmitter } from 'events'
import { rmSync, statSync } from 'fs'
import { readFile } from 'fs/promises'
import memoize from 'lodash-es/memoize.js'
import { createRequire } from 'module'
import { join, resolve, sep } from 'path'
import { stripVTControlCharacters } from 'util'
import {
  getAdditionalDirectoriesForClaudeMd,
  getCwdState,
  getOriginalCwd,
  isPersonalSession,
} from '../../bootstrap/state.js'
import { getShellGuardDir } from '../shell/shellGuards.js'
import { logForDebugging } from '../debug.js'
import { expandPath } from '../path.js'
import { getPlatform, type Platform } from '../platform.js'
import {
  getProjectFileCandidates,
  getProjectMcpPathCandidates,
  getProjectScheduledTasksPathCandidates,
  getProjectSettingsRelativePathCandidates,
  getProjectSubdirCandidates,
} from '../productPaths.js'
import { settingsChangeDetector } from '../settings/changeDetector.js'
import { SETTING_SOURCES, type SettingSource } from '../settings/constants.js'
import { getManagedSettingsDropInDir } from '../settings/managedPath.js'
import {
  getInitialSettings,
  getSettings_DEPRECATED,
  getSettingsFilePathForSource,
  getSettingsForSource,
  getSettingsRootPathForSource,
  updateSettingsForSource,
} from '../settings/settings.js'
import type { SettingsJson } from '../settings/types.js'
import type {
  SandboxCredentialsConfig,
  SandboxTlsTerminateConfig,
} from '../../entrypoints/sandboxTypes.js'
import { collectAmbiguousDomainWarnings } from '../settings/validation.js'
import type { ValidationError } from '../settings/validation.js'

// ============================================================================
// Settings Converter
// ============================================================================

import { BASH_TOOL_NAME } from 'src/tools/BashTool/toolName.js'
import { FILE_EDIT_TOOL_NAME } from 'src/tools/FileEditTool/constants.js'
import { FILE_READ_TOOL_NAME } from 'src/tools/FileReadTool/prompt.js'
import { WEB_FETCH_TOOL_NAME } from 'src/tools/WebFetchTool/prompt.js'
import { errorMessage } from '../errors.js'
import { getClaudeTempDir } from '../permissions/filesystem.js'
import { permissionRuleValueFromString } from '../permissions/permissionRuleParser.js'
import { ripgrepCommand } from '../ripgrep.js'

// The rule parser is imported, not copied. An earlier local copy existed to
// "avoid a circular dependency" (permissions.ts imports SandboxManager), but
// that cycle already exists via getClaudeTempDir below
// (sandbox-adapter -> permissions/filesystem.ts -> permissions.ts ->
// sandbox-adapter), and permissionRuleParser.ts reaches nothing in this file,
// so the import adds no module to this file's closure.
//
// SECURITY: the copy had drifted to a naive /^([^(]+)\(([^)]+)\)$/, which
// silently drops every rule whose content contains a parenthesis — literal
// (a directory named "Docs (v2)") or escaped (`Edit(//x/Docs \(v2\)/**)`, the
// form permissionRuleValueToString writes). A dropped rule has no ruleContent,
// so the Edit/Read loops below skipped it: a deny rule never reached
// denyWrite/denyRead and the sandbox left a folder the user marked read-only
// writable from Bash. Parse with the same code the permission layer uses so the
// two can never disagree about what a rule means.

function permissionRuleExtractPrefix(permissionRule: string): string | null {
  const match = permissionRule.match(/^(.+):\*$/)
  return match?.[1] ?? null
}

/**
 * Format a host for a `WebFetch(domain:...)` rule, bracketing IPv6 literals.
 *
 * Keeps the sandbox approval path consistent with the WebFetch tool path,
 * which derives rule content from `URL.hostname` and so already brackets
 * (`[fd00::1]`), and with sandbox-runtime's bracket-aware pattern parser.
 */
export function formatDomainRuleHost(host: string | undefined): string {
  if (!host || !host.includes(':') || host.startsWith('[')) return host ?? ''
  return `[${host}]`
}

/**
 * Ambiguous IPv6 entries across the settings cascade, for the /sandbox panel.
 *
 * `/sandbox` is where this fork sends users for sandbox config problems —
 * the agentic /doctor puts sandbox state out of scope (see Check 0 in
 * doctorPrompt.ts) — so the same finding surfaces here as well as in the
 * `noa doctor` screen.
 */
export function getAmbiguousDomainEntries(): string[] {
  const entries = new Set<string>()
  for (const warning of getAmbiguousDomainWarnings()) {
    entries.add(String(warning.invalidValue))
  }
  return [...entries]
}

/**
 * The shared source for both surfaces, so the `noa doctor` screen and the
 * `/sandbox` panel never disagree.
 *
 * invalidValue is settings-file bytes rendered into a terminal — strip VT
 * control characters here so neither surface has to remember to.
 */
export function getAmbiguousDomainWarnings(): ValidationError[] {
  const warnings: ValidationError[] = []
  for (const source of SETTING_SOURCES) {
    const settings = getSettingsForSource(source)
    if (!settings) continue
    const filePath = getSettingsFilePathForSource(source) ?? source
    warnings.push(...collectAmbiguousDomainWarnings(settings, filePath))
  }
  for (const warning of warnings) {
    if (typeof warning.invalidValue === 'string') {
      warning.invalidValue = stripVTControlCharacters(warning.invalidValue)
    }
  }
  return warnings
}

/**
 * Resolve Claude Code-specific path patterns for sandbox-runtime.
 *
 * Claude Code uses special path prefixes in permission rules:
 * - `//path` → absolute from filesystem root (becomes `/path`)
 * - `/path` → relative to settings file directory (becomes `$SETTINGS_DIR/path`)
 * - `~/path` → passed through (sandbox-runtime handles this)
 * - `./path` or `path` → passed through (sandbox-runtime handles this)
 *
 * This function only handles CC-specific conventions (`//` and `/`).
 * Standard path patterns like `~/` and relative paths are passed through
 * for sandbox-runtime's normalizePathForSandbox to handle.
 *
 * @param pattern The path pattern from a permission rule
 * @param source The settings source this pattern came from (needed to resolve `/path` patterns)
 */
export function resolvePathPatternForSandbox(
  pattern: string,
  source: SettingSource,
): string {
  // Handle // prefix - absolute from root (CC-specific convention)
  if (pattern.startsWith('//')) {
    return pattern.slice(1) // "//.aws/**" → "/.aws/**"
  }

  // Handle / prefix - relative to settings file directory (CC-specific convention)
  // Note: ~/path and relative paths are passed through for sandbox-runtime to handle
  if (pattern.startsWith('/') && !pattern.startsWith('//')) {
    const root = getSettingsRootPathForSource(source)
    // Pattern like "/foo/**" becomes "${root}/foo/**"
    return resolve(root, pattern.slice(1))
  }

  // Other patterns (~/path, ./path, path) pass through as-is
  // sandbox-runtime's normalizePathForSandbox will handle them
  return pattern
}

/**
 * Resolve paths from sandbox.filesystem.* settings (allowWrite, denyWrite, etc).
 *
 * Unlike permission rules (Edit/Read), these settings use standard path semantics:
 * - `/path` → absolute path (as written, NOT settings-relative)
 * - `~/path` → expanded to home directory
 * - `./path` or `path` → relative to settings file directory
 * - `//path` → absolute (legacy permission-rule syntax, accepted for compat)
 *
 * resolvePathPatternForSandbox treats `/Users/foo/.cargo` as settings-relative
 * (permission-rule convention). Users reasonably expect absolute paths in
 * sandbox.filesystem.allowWrite to work as-is.
 *
 * Also expands `~` here rather than relying on sandbox-runtime, because
 * sandbox-runtime's getFsWriteConfig() does not call normalizePathForSandbox
 * on allowWrite paths (it only strips trailing glob suffixes).
 */
export function resolveSandboxFilesystemPath(
  pattern: string,
  source: SettingSource,
): string {
  // Legacy permission-rule escape: //path → /path. Kept for compat with
  // users who worked around that by writing //Users/foo/.cargo in config.
  if (pattern.startsWith('//')) return pattern.slice(1)
  return expandPath(pattern, getSettingsRootPathForSource(source))
}

/**
 * Check if only managed sandbox domains should be used.
 * This is true when policySettings has sandbox.network.allowManagedDomainsOnly: true
 */
export function shouldAllowManagedSandboxDomainsOnly(): boolean {
  return (
    getSettingsForSource('policySettings')?.sandbox?.network
      ?.allowManagedDomainsOnly === true
  )
}

const STRICT_ALLOWLIST_SOURCES = [
  'userSettings',
  'flagSettings',
  'policySettings',
] as const

/**
 * sandbox.network.strictAllowlist from a source a repository cannot write.
 * Under it, the configured allowlist is the whole allowlist: project and local
 * settings cannot add hosts and no host is granted on a prompt.
 */
export function isStrictSandboxAllowlist(): boolean {
  return STRICT_ALLOWLIST_SOURCES.some(
    source =>
      getSettingsForSource(source)?.sandbox?.network?.strictAllowlist === true,
  )
}

function shouldAllowManagedReadPathsOnly(): boolean {
  return (
    getSettingsForSource('policySettings')?.sandbox?.filesystem
      ?.allowManagedReadPathsOnly === true
  )
}

/**
 * The user's own allow rules and extra directories were granted for coding, so a
 * Personal session's commands get no network or write access from them. A grant
 * another source also makes stays.
 */
function inheritsGrants(source: SettingSource): boolean {
  return source !== 'userSettings' || !isPersonalSession()
}

function inheritedGrants(
  settings: SettingsJson,
  key: 'allow' | 'additionalDirectories',
): string[] {
  const merged = settings.permissions?.[key] || []
  if (inheritsGrants('userSettings')) return merged
  const fromUser = getSettingsForSource('userSettings')?.permissions?.[key] || []
  return merged.filter(
    entry =>
      !fromUser.includes(entry) ||
      SETTING_SOURCES.some(
        source =>
          inheritsGrants(source) &&
          getSettingsForSource(source)?.permissions?.[key]?.includes(entry),
      ),
  )
}

/** The shell guard directory the current config keeps sandboxed commands from writing to. */
let deniedShellGuardDir: string | undefined

/**
 * Convert Claude Code settings format to SandboxRuntimeConfig format
 * (Function exported for testing)
 *
 * @param settings Merged settings (used for sandbox config like network, ripgrep, etc.)
 */
export function convertToSandboxRuntimeConfig(
  settings: SettingsJson,
): SandboxRuntimeConfig {
  const permissions = settings.permissions || {}
  // A Personal session's host sets its whole sandbox; exceptions the user made for coding do not widen it.
  const granted = inheritsGrants('userSettings')
    ? settings.sandbox
    : getSettingsForSource('flagSettings')?.sandbox

  // Extract network domains from WebFetch rules
  const allowedDomains: string[] = []
  const deniedDomains: string[] = []

  // When allowManagedSandboxDomainsOnly is enabled, only use domains from policy settings
  if (shouldAllowManagedSandboxDomainsOnly()) {
    const policySettings = getSettingsForSource('policySettings')
    for (const domain of policySettings?.sandbox?.network?.allowedDomains ||
      []) {
      allowedDomains.push(domain)
    }
    for (const ruleString of policySettings?.permissions?.allow || []) {
      const rule = permissionRuleValueFromString(ruleString)
      if (
        rule.toolName === WEB_FETCH_TOOL_NAME &&
        rule.ruleContent?.startsWith('domain:')
      ) {
        allowedDomains.push(rule.ruleContent.substring('domain:'.length))
      }
    }
  } else if (isStrictSandboxAllowlist()) {
    for (const source of STRICT_ALLOWLIST_SOURCES) {
      const sourceSettings = getSettingsForSource(source)
      for (const domain of (inheritsGrants(source) &&
        sourceSettings?.sandbox?.network?.allowedDomains) ||
        []) {
        allowedDomains.push(domain)
      }
      for (const ruleString of (inheritsGrants(source) &&
        sourceSettings?.permissions?.allow) ||
        []) {
        const rule = permissionRuleValueFromString(ruleString)
        if (
          rule.toolName === WEB_FETCH_TOOL_NAME &&
          rule.ruleContent?.startsWith('domain:')
        ) {
          allowedDomains.push(rule.ruleContent.substring('domain:'.length))
        }
      }
    }
  } else {
    for (const domain of granted?.network?.allowedDomains || []) {
      allowedDomains.push(domain)
    }
    for (const ruleString of inheritedGrants(settings, 'allow')) {
      const rule = permissionRuleValueFromString(ruleString)
      if (
        rule.toolName === WEB_FETCH_TOOL_NAME &&
        rule.ruleContent?.startsWith('domain:')
      ) {
        allowedDomains.push(rule.ruleContent.substring('domain:'.length))
      }
    }
  }

  for (const domain of settings.sandbox?.network?.deniedDomains || []) {
    deniedDomains.push(domain)
  }

  for (const ruleString of permissions.deny || []) {
    const rule = permissionRuleValueFromString(ruleString)
    if (
      rule.toolName === WEB_FETCH_TOOL_NAME &&
      rule.ruleContent?.startsWith('domain:')
    ) {
      deniedDomains.push(rule.ruleContent.substring('domain:'.length))
    }
  }

  // Extract filesystem paths from Edit and Read rules
  // Always include current directory and Claude temp directory as writable
  // The temp directory is needed for Shell.ts cwd tracking files
  const allowWrite: string[] = ['.', getClaudeTempDir()]
  const denyWrite: string[] = []
  const denyRead: string[] = []
  const allowRead: string[] = []
  const credentialFiles: NonNullable<SandboxCredentialsConfig['files']> = []
  const credentialEnvVars: NonNullable<SandboxCredentialsConfig['envVars']> = []
  const credentialAwsPairs: NonNullable<SandboxCredentialsConfig['awsPairs']> = []
  let resolvedTlsTerminate: SandboxTlsTerminateConfig | undefined

  // Always deny writes to settings.json files to prevent sandbox escape
  // This blocks settings in the original working directory (where Claude Code started)
  const settingsPaths = SETTING_SOURCES.map(source =>
    getSettingsFilePathForSource(source),
  ).filter((p): p is string => p !== undefined)
  denyWrite.push(...settingsPaths)
  denyWrite.push(getManagedSettingsDropInDir())

  // The rm and git wrappers also run for commands outside the sandbox.
  deniedShellGuardDir = getShellGuardDir()
  if (deniedShellGuardDir) denyWrite.push(deniedShellGuardDir)

  // Also block settings files in the current working directory if it differs from original
  // This handles the case where the user has cd'd to a different directory
  const cwd = getCwdState()
  const originalCwd = getOriginalCwd()
  if (cwd !== originalCwd) {
    for (const relativePath of getProjectSettingsRelativePathCandidates(
      'settings.json',
    ).concat(getProjectSettingsRelativePathCandidates('settings.local.json'))) {
      denyWrite.push(resolve(cwd, relativePath))
    }
  }

  // Keep auto-loaded project configuration behind the same approval boundary in Bash and file tools.
  const projectConfigDenyDirs = [
    'agents',
    'commands',
    'hooks',
    'output-styles',
    'routines',
    'rules',
    'skills',
    'workflows',
  ]
  for (const projectDir of new Set([originalCwd, cwd])) {
    for (const subdir of projectConfigDenyDirs) {
      denyWrite.push(...getProjectSubdirCandidates(projectDir, subdir))
    }
    denyWrite.push(
      ...getProjectFileCandidates(projectDir, 'loop.md'),
      ...getProjectMcpPathCandidates(projectDir),
      ...getProjectScheduledTasksPathCandidates(projectDir),
    )
  }

  // SECURITY: Git's is_git_directory() treats cwd as a bare repo if it has
  // HEAD + objects/ + refs/. An attacker planting these (plus a config with
  // core.fsmonitor) escapes the sandbox when Claude's unsandboxed git runs.
  //
  // Unconditionally denying these paths makes sandbox-runtime mount
  // /dev/null at non-existent ones, which (a) leaves a 0-byte HEAD stub on
  // the host and (b) breaks `git log HEAD` inside bwrap ("ambiguous argument").
  // So: if a file exists, denyWrite (ro-bind in place, no stub). If not, scrub
  // it post-command in scrubBareGitRepoFiles() — planted files are gone before
  // unsandboxed git runs; inside the command, git is itself sandboxed.
  bareGitRepoScrubPaths.length = 0
  const bareGitRepoFiles = ['HEAD', 'objects', 'refs', 'hooks', 'config']
  for (const dir of cwd === originalCwd ? [originalCwd] : [originalCwd, cwd]) {
    for (const gitFile of bareGitRepoFiles) {
      const p = resolve(dir, gitFile)
      try {
        // eslint-disable-next-line custom-rules/no-sync-fs -- refreshConfig() must be sync
        statSync(p)
        denyWrite.push(p)
      } catch {
        bareGitRepoScrubPaths.push(p)
      }
    }
  }

  // If we detected a git worktree during initialize(), the main repo path is
  // cached in worktreeMainRepoPath. Git operations in a worktree need write
  // access to the main repo's .git directory for index.lock etc.
  // This is resolved once at init time (worktree status doesn't change mid-session).
  if (worktreeMainRepoPath && worktreeMainRepoPath !== cwd) {
    allowWrite.push(worktreeMainRepoPath)
  }

  // Include directories added via --add-dir CLI flag or /add-dir command.
  // These must be in allowWrite so that Bash commands (which run inside the
  // sandbox) can access them — not just file tools, which check permissions
  // at the app level via pathInAllowedWorkingPath().
  // Two sources: persisted in settings, and session-only in bootstrap state.
  const additionalDirs = new Set([
    ...inheritedGrants(settings, 'additionalDirectories'),
    ...getAdditionalDirectoriesForClaudeMd(),
  ])
  allowWrite.push(...additionalDirs)

  // Iterate through each settings source to resolve paths correctly
  // Path patterns like `/foo` are relative to the settings file directory,
  // so we need to know which source each rule came from
  for (const source of SETTING_SOURCES) {
    const sourceSettings = getSettingsForSource(source)

    // Extract filesystem paths from permission rules
    if (sourceSettings?.permissions) {
      for (const ruleString of (inheritsGrants(source) &&
        sourceSettings.permissions.allow) ||
        []) {
        const rule = permissionRuleValueFromString(ruleString)
        if (rule.toolName === FILE_EDIT_TOOL_NAME && rule.ruleContent) {
          allowWrite.push(
            resolvePathPatternForSandbox(rule.ruleContent, source),
          )
        }
      }

      for (const ruleString of sourceSettings.permissions.deny || []) {
        const rule = permissionRuleValueFromString(ruleString)
        if (rule.toolName === FILE_EDIT_TOOL_NAME && rule.ruleContent) {
          denyWrite.push(resolvePathPatternForSandbox(rule.ruleContent, source))
        }
        if (rule.toolName === FILE_READ_TOOL_NAME && rule.ruleContent) {
          denyRead.push(resolvePathPatternForSandbox(rule.ruleContent, source))
        }
      }
    }

    // Extract filesystem paths from sandbox.filesystem settings
    // sandbox.filesystem.* uses standard path semantics (/path = absolute),
    // NOT the permission-rule convention (/path = settings-relative).
    const fs = sourceSettings?.sandbox?.filesystem
    if (fs) {
      for (const p of (inheritsGrants(source) && fs.allowWrite) || []) {
        allowWrite.push(resolveSandboxFilesystemPath(p, source))
      }
      for (const p of fs.denyWrite || []) {
        denyWrite.push(resolveSandboxFilesystemPath(p, source))
      }
      for (const p of fs.denyRead || []) {
        denyRead.push(resolveSandboxFilesystemPath(p, source))
      }
      if (!shouldAllowManagedReadPathsOnly() || source === 'policySettings') {
        for (const p of (inheritsGrants(source) && fs.allowRead) || []) {
          allowRead.push(resolveSandboxFilesystemPath(p, source))
        }
      }
    }

    const sourceTls = sourceSettings?.sandbox?.network?.tlsTerminate
    if (sourceTls && inheritsGrants(source)) {
      resolvedTlsTerminate = {
        ...resolvedTlsTerminate,
        ...sourceTls,
        ...(sourceTls.caCertPath && {
          caCertPath: resolveSandboxFilesystemPath(
            sourceTls.caCertPath,
            source,
          ),
        }),
        ...(sourceTls.caKeyPath && {
          caKeyPath: resolveSandboxFilesystemPath(sourceTls.caKeyPath, source),
        }),
        ...(sourceTls.excludeDomains && {
          excludeDomains: [
            ...(resolvedTlsTerminate?.excludeDomains ?? []),
            ...sourceTls.excludeDomains,
          ],
        }),
        ...(sourceTls.extraCaCertPaths && {
          extraCaCertPaths: [
            ...(resolvedTlsTerminate?.extraCaCertPaths ?? []),
            ...sourceTls.extraCaCertPaths.map(p =>
              resolveSandboxFilesystemPath(p, source),
            ),
          ],
        }),
      }
    }

    const sourceCreds = sourceSettings?.sandbox?.credentials
    if (sourceCreds) {
      // Only a deny entry carries over; the others hand a command a stand-in for the credential.
      const applies = (entry: { mode?: string }) =>
        inheritsGrants(source) || entry.mode === 'deny'
      for (const file of (sourceCreds.files || []).filter(applies)) {
        credentialFiles.push({
          ...file,
          path: resolveSandboxFilesystemPath(file.path, source),
        })
      }
      for (const envVar of (sourceCreds.envVars || []).filter(applies)) {
        credentialEnvVars.push(envVar)
      }
      for (const pair of (inheritsGrants(source) && sourceCreds.awsPairs) || []) {
        credentialAwsPairs.push(pair)
      }
    }
  }
  // Ripgrep config for sandbox. User settings take priority; otherwise pass our rg.
  // In embedded mode (argv0='rg' dispatch), sandbox-runtime spawns with argv0 set.
  const { rgPath, rgArgs, argv0 } = ripgrepCommand()
  const ripgrepConfig = settings.sandbox?.ripgrep ?? {
    command: rgPath,
    args: rgArgs,
    argv0,
  }

  const mergedCredentials = inheritsGrants('userSettings')
    ? settings.sandbox?.credentials
    : {
        ...granted?.credentials,
        preset: settings.sandbox?.credentials?.preset,
      }
  const presetCredentialFiles: NonNullable<SandboxCredentialsConfig['files']> =
    mergedCredentials?.preset === 'standard'
      ? STANDARD_CREDENTIAL_DENY_PATHS.map(p => ({
          path: expandPath(p, cwd),
          mode: 'deny' as const,
        }))
      : []
  const explicitCredentialFiles =
    credentialFiles.length > 0 ? credentialFiles : (mergedCredentials?.files ?? [])
  const explicitFilePaths = new Set(explicitCredentialFiles.map(f => f.path))
  const finalCredentialFiles = [
    ...explicitCredentialFiles,
    ...presetCredentialFiles.filter(f => !explicitFilePaths.has(f.path)),
  ]
  const finalCredentialEnvVars =
    credentialEnvVars.length > 0
      ? credentialEnvVars
      : (mergedCredentials?.envVars ?? [])
  const finalCredentialAwsPairs =
    credentialAwsPairs.length > 0
      ? credentialAwsPairs
      : (mergedCredentials?.awsPairs ?? [])
  const hasCredentials =
    finalCredentialFiles.length > 0 ||
    finalCredentialEnvVars.length > 0 ||
    finalCredentialAwsPairs.length > 0 ||
    mergedCredentials?.allowPlaintextInject !== undefined ||
    mergedCredentials?.sigv4 !== undefined
  const credentialsConfig: SandboxRuntimeConfig['credentials'] = hasCredentials
    ? {
        ...(finalCredentialFiles.length > 0 && { files: finalCredentialFiles }),
        ...(finalCredentialEnvVars.length > 0 && {
          envVars: finalCredentialEnvVars,
        }),
        ...(finalCredentialAwsPairs.length > 0 && {
          awsPairs: finalCredentialAwsPairs,
        }),
        ...(mergedCredentials?.allowPlaintextInject !== undefined && {
          allowPlaintextInject: mergedCredentials.allowPlaintextInject,
        }),
        ...(mergedCredentials?.sigv4 !== undefined && {
          sigv4: mergedCredentials.sigv4,
        }),
      }
    : undefined
  const finalTlsTerminate =
    resolvedTlsTerminate ?? granted?.network?.tlsTerminate

  return {
    network: {
      allowedDomains,
      deniedDomains,
      allowUnixSockets: granted?.network?.allowUnixSockets,
      allowAllUnixSockets: granted?.network?.allowAllUnixSockets,
      allowLocalBinding: granted?.network?.allowLocalBinding,
      allowLocalPorts: granted?.network?.allowLocalPorts,
      allowMachLookup: granted?.network?.allowMachLookup,
      httpProxyPort: granted?.network?.httpProxyPort,
      socksProxyPort: granted?.network?.socksProxyPort,
      ...(finalTlsTerminate !== undefined && {
        tlsTerminate: finalTlsTerminate,
      }),
    },
    filesystem: {
      denyRead,
      allowRead,
      allowWrite,
      denyWrite,
      allowGitConfig: granted?.filesystem?.allowGitConfig,
      disabled: settings.sandbox?.filesystem?.disabled,
    },
    ...(credentialsConfig !== undefined && { credentials: credentialsConfig }),
    ignoreViolations: settings.sandbox?.ignoreViolations,
    enableWeakerNestedSandbox: granted?.enableWeakerNestedSandbox,
    enableWeakerNetworkIsolation: granted?.enableWeakerNetworkIsolation,
    allowAppleEvents: granted?.allowAppleEvents,
    ripgrep: ripgrepConfig,
  }
}

// ============================================================================
// Claude CLI-specific state
// ============================================================================

const STANDARD_CREDENTIAL_DENY_PATHS = [
  '~/.ssh',
  '~/.aws',
  '~/.gnupg',
  '~/.kube',
  '~/.docker/config.json',
  '~/.npmrc',
  '~/.pypirc',
  '~/.netrc',
  '~/.config/gh',
  '~/.config/gcloud',
] as const

let initializationPromise: Promise<void> | undefined
let lastInitializationError: string | undefined
let settingsSubscriptionCleanup: (() => void) | undefined

// Cached main repo path for git worktrees, resolved once during initialize().
// In a worktree, .git is a file containing "gitdir: /path/to/main/repo/.git/worktrees/name".
// undefined = not yet resolved; null = not a worktree or detection failed.
let worktreeMainRepoPath: string | null | undefined

// Bare-repo files at cwd that didn't exist at config time and should be
// scrubbed if they appear after a sandboxed command. See anthropics/claude-code#29316.
const bareGitRepoScrubPaths: string[] = []

/**
 * Delete bare-repo files planted at cwd during a sandboxed command, before
 * Claude's unsandboxed git calls can see them. See the SECURITY block above
 * bareGitRepoFiles. anthropics/claude-code#29316.
 */
function scrubBareGitRepoFiles(): void {
  for (const p of bareGitRepoScrubPaths) {
    try {
      // eslint-disable-next-line custom-rules/no-sync-fs -- cleanupAfterCommand must be sync (Shell.ts:367)
      rmSync(p, { recursive: true })
      logForDebugging(`[Sandbox] scrubbed planted bare-repo file: ${p}`)
    } catch {
      // ENOENT is the expected common case — nothing was planted
    }
  }
}

/**
 * Detect if cwd is a git worktree and resolve the main repo path.
 * Called once during initialize() and cached for the session.
 * In a worktree, .git is a file (not a directory) containing "gitdir: ...".
 * If .git is a directory, readFile throws EISDIR and we return null.
 */
async function detectWorktreeMainRepoPath(cwd: string): Promise<string | null> {
  const gitPath = join(cwd, '.git')
  try {
    const gitContent = await readFile(gitPath, { encoding: 'utf8' })
    const gitdirMatch = gitContent.match(/^gitdir:\s*(.+)$/m)
    if (!gitdirMatch?.[1]) {
      return null
    }
    // gitdir may be relative (rare, but git accepts it) — resolve against cwd
    const gitdir = resolve(cwd, gitdirMatch[1].trim())
    // gitdir format: /path/to/main/repo/.git/worktrees/worktree-name
    // Match the /.git/worktrees/ segment specifically — indexOf('.git') alone
    // would false-match paths like /home/user/.github-projects/...
    const marker = `${sep}.git${sep}worktrees${sep}`
    const markerIndex = gitdir.lastIndexOf(marker)
    if (markerIndex > 0) {
      return gitdir.substring(0, markerIndex)
    }
    return null
  } catch {
    // Not in a worktree, .git is a directory (EISDIR), or can't read .git file
    return null
  }
}

/**
 * Check if dependencies are available (memoized)
 * Returns { errors, warnings } - errors mean sandbox cannot run
 */
const checkDependencies = memoize((): SandboxDependencyCheck => {
  const { rgPath, rgArgs } = ripgrepCommand()
  return (
    callBaseSandboxMethod<SandboxDependencyCheck>('checkDependencies', {
      warnings: [],
      errors: [],
    }, {
      command: rgPath,
      args: rgArgs,
    }) ?? { warnings: [], errors: [] }
  )
})

function getSandboxEnabledSetting(): boolean {
  try {
    const settings = getSettings_DEPRECATED()
    return settings?.sandbox?.enabled ?? false
  } catch (error) {
    logForDebugging(`Failed to get settings for sandbox check: ${error}`)
    return false
  }
}

function isAutoAllowBashIfSandboxedEnabled(): boolean {
  const settings = getSettings_DEPRECATED()
  return settings?.sandbox?.autoAllowBashIfSandboxed ?? isPersonalSession()
}

function areUnsandboxedCommandsAllowed(): boolean {
  const settings = getSettings_DEPRECATED()
  return settings?.sandbox?.allowUnsandboxedCommands ?? true
}

function isSandboxRequired(): boolean {
  const settings = getSettings_DEPRECATED()
  return (
    getSandboxEnabledSetting() &&
    (settings?.sandbox?.failIfUnavailable ?? false)
  )
}

/**
 * Check if the current platform is supported for sandboxing (memoized)
 * Supports: macOS, Linux, and WSL2+ (WSL1 is not supported)
 */
const isSupportedPlatform = memoize((): boolean => {
  return callBaseSandboxMethod<boolean>('isSupportedPlatform', false)
})

/**
 * Check if the current platform is in the enabledPlatforms list.
 *
 * This is an undocumented setting that allows restricting sandbox to specific platforms.
 * When enabledPlatforms is not set, all supported platforms are allowed.
 *
 * Added to unblock NVIDIA enterprise rollout: they want to enable autoAllowBashIfSandboxed
 * but only on macOS initially, since Linux/WSL sandbox support is newer. This allows
 * setting enabledPlatforms: ["macos"] to disable sandbox (and auto-allow) on other platforms.
 */
function isPlatformInEnabledList(): boolean {
  // A Personal session's host decides whether its commands are sandboxed.
  if (isPersonalSession()) return true
  try {
    const settings = getInitialSettings()
    const enabledPlatforms = (
      settings?.sandbox as { enabledPlatforms?: Platform[] } | undefined
    )?.enabledPlatforms

    if (enabledPlatforms === undefined) {
      return true
    }

    if (enabledPlatforms.length === 0) {
      return false
    }

    const currentPlatform = getPlatform()
    return enabledPlatforms.includes(currentPlatform)
  } catch (error) {
    logForDebugging(`Failed to check enabledPlatforms: ${error}`)
    return true // Default to enabled if we can't read settings
  }
}

/**
 * Check if sandboxing is enabled
 * This checks the user's enabled setting, platform support, and enabledPlatforms restriction
 */
function isSandboxingEnabled(): boolean {
  if (!isSupportedPlatform()) {
    return false
  }

  if ((checkDependencies().errors ?? []).length > 0) {
    return false
  }

  // Check if current platform is in the enabledPlatforms list (undocumented setting)
  if (!isPlatformInEnabledList()) {
    return false
  }

  return getSandboxEnabledSetting()
}

/**
 * If the user explicitly enabled sandbox (sandbox.enabled: true in settings)
 * but it cannot actually run, return a human-readable reason. Otherwise
 * return undefined.
 *
 * isSandboxingEnabled() silently returns false when dependencies are missing,
 * giving users zero feedback that their explicit security setting is being
 * ignored. This is a security footgun — users configure allowedDomains
 * expecting enforcement, get none.
 *
 * Call this once at startup (REPL/print) and surface the reason if present.
 * Does not cover the case where the user never enabled sandbox (no noise).
 */
function getSandboxUnavailableReason(): string | undefined {
  // Only warn if user explicitly asked for sandbox. If they didn't enable
  // it, missing deps are irrelevant.
  if (!getSandboxEnabledSetting()) {
    return undefined
  }

  if (!isSupportedPlatform()) {
    const platform = getPlatform()
    if (platform === 'wsl') {
      return 'sandbox.enabled is set but WSL1 is not supported (requires WSL2)'
    }
    return `sandbox.enabled is set but ${platform} is not supported (requires macOS, Linux, or WSL2)`
  }

  if (!isPlatformInEnabledList()) {
    return `sandbox.enabled is set but ${getPlatform()} is not in sandbox.enabledPlatforms`
  }

  const deps = checkDependencies()
  if ((deps.errors ?? []).length > 0) {
    const platform = getPlatform()
    const hint =
      platform === 'macos'
        ? 'run /sandbox or /doctor for details'
        : 'install missing tools (e.g. apt install bubblewrap socat) or run /sandbox for details'
    return `sandbox.enabled is set but dependencies are missing: ${(deps.errors ?? []).join(', ')} · ${hint}`
  }

  if (lastInitializationError) {
    return `sandbox.enabled is set but initialization failed: ${lastInitializationError}`
  }

  return undefined
}

/**
 * Get glob patterns that won't work fully on Linux/WSL
 */
function getLinuxGlobPatternWarnings(): string[] {
  // Only return warnings on Linux/WSL (bubblewrap doesn't support globs)
  const platform = getPlatform()
  if (platform !== 'linux' && platform !== 'wsl') {
    return []
  }

  try {
    const settings = getSettings_DEPRECATED()

    // Only return warnings when sandboxing is enabled (check settings directly, not cached value)
    if (!settings?.sandbox?.enabled) {
      return []
    }

    const permissions = settings?.permissions || {}
    const warnings: string[] = []

    // Helper to check if a path has glob characters (excluding trailing /**)
    const hasGlobs = (path: string): boolean => {
      const stripped = path.replace(/\/\*\*$/, '')
      return /[*?[\]]/.test(stripped)
    }

    for (const ruleString of [
      ...(permissions.allow || []),
      ...(permissions.deny || []),
    ]) {
      const rule = permissionRuleValueFromString(ruleString)
      if (
        (rule.toolName === FILE_EDIT_TOOL_NAME ||
          rule.toolName === FILE_READ_TOOL_NAME) &&
        rule.ruleContent &&
        hasGlobs(rule.ruleContent)
      ) {
        warnings.push(ruleString)
      }
    }

    return warnings
  } catch (error) {
    logForDebugging(`Failed to get Linux glob pattern warnings: ${error}`)
    return []
  }
}

/**
 * Check if sandbox settings are locked by policy
 */
function areSandboxSettingsLockedByPolicy(): boolean {
  // Check if sandbox settings are explicitly set in any source that overrides localSettings
  // These sources have higher priority than localSettings and would make local changes ineffective
  const overridingSources = ['flagSettings', 'policySettings'] as const

  for (const source of overridingSources) {
    const settings = getSettingsForSource(source)
    if (
      settings?.sandbox?.enabled !== undefined ||
      settings?.sandbox?.autoAllowBashIfSandboxed !== undefined ||
      settings?.sandbox?.allowUnsandboxedCommands !== undefined
    ) {
      return true
    }
  }

  return false
}

/**
 * Set sandbox settings
 */
async function setSandboxSettings(options: {
  enabled?: boolean
  autoAllowBashIfSandboxed?: boolean
  allowUnsandboxedCommands?: boolean
}): Promise<void> {
  const existingSettings = getSettingsForSource('localSettings')

  // Note: Memoized caches auto-invalidate when settings change because they use
  // the settings object as the cache key (new settings object = cache miss)

  updateSettingsForSource('localSettings', {
    sandbox: {
      ...existingSettings?.sandbox,
      ...(options.enabled !== undefined && { enabled: options.enabled }),
      ...(options.autoAllowBashIfSandboxed !== undefined && {
        autoAllowBashIfSandboxed: options.autoAllowBashIfSandboxed,
      }),
      ...(options.allowUnsandboxedCommands !== undefined && {
        allowUnsandboxedCommands: options.allowUnsandboxedCommands,
      }),
    },
  })
}

/**
 * Get excluded commands (commands that should not be sandboxed)
 */
function getExcludedCommands(): string[] {
  const settings = getSettings_DEPRECATED()
  return settings?.sandbox?.excludedCommands ?? []
}

function assertReadDenyTargetsAreNotHardLinked(
  customConfig?: Partial<SandboxRuntimeConfig>,
): void {
  const customFilesystem = customConfig?.filesystem as
    | {
        disabled?: boolean
        denyRead?: Array<string | { path: string; literal?: boolean }>
      }
    | undefined
  const fsDisabled =
    customFilesystem?.disabled ??
    getSettings_DEPRECATED()?.sandbox?.filesystem?.disabled
  if (getPlatform() !== 'macos' || fsDisabled) {
    return
  }
  const customCredentialFiles = (
    customConfig?.credentials as { files?: Array<{ path: string }> } | undefined
  )?.files
  let credentialDenyPaths: string[]
  if (customCredentialFiles) {
    credentialDenyPaths = customCredentialFiles.map(f => f.path)
  } else {
    credentialDenyPaths = []
    for (const source of SETTING_SOURCES) {
      const sourceFiles = getSettingsForSource(source)?.sandbox?.credentials?.files
      for (const file of sourceFiles || []) {
        credentialDenyPaths.push(resolveSandboxFilesystemPath(file.path, source))
      }
    }
    if (getSettings_DEPRECATED()?.sandbox?.credentials?.preset === 'standard') {
      const cwd = getCwdState()
      for (const p of STANDARD_CREDENTIAL_DENY_PATHS) {
        credentialDenyPaths.push(expandPath(p, cwd))
      }
    }
  }
  const denyRead = [
    ...(customFilesystem?.denyRead ?? getSafeFsReadConfig().denyOnly),
    ...credentialDenyPaths,
  ]
  for (const entry of denyRead) {
    const pathPattern = typeof entry === 'string' ? entry : entry.path
    const expandedPath = expandPath(pathPattern, getCwdState())
    let paths: string[]
    if (typeof entry !== 'string' || !/[*?[\]]/.test(pathPattern)) {
      paths = [expandedPath]
    } else {
      const normalized = normalizePathForSandbox(expandedPath)
      if (globBaseDirIsRoot(globPatternBaseDir(normalized))) {
        throw new Error(
          `Sandbox deny refused: cannot audit hardlinks for root glob '${pathPattern}'`,
        )
      }
      const walk = walkGlobPattern(expandedPath, {
        followSymlinkedDirectories: true,
      })
      if (walk.unlisted.length > 0 || walk.uninspectableLinks.size > 0) {
        throw new Error(
          `Sandbox deny refused: could not fully audit hardlinks for '${pathPattern}'`,
        )
      }
      paths = walk.matches
    }
    for (const path of paths) {
      // eslint-disable-next-line custom-rules/no-sync-fs -- the command must be rejected before it is spawned
      const stat = statSync(path, { throwIfNoEntry: false })
      if (stat?.isFile() && stat.nlink > 1) {
        throw new Error(
          `Sandbox deny refused: '${path}' has ${stat.nlink} hardlink(s); ` +
            'the deny would be kept or removed through one name only',
        )
      }
    }
  }
}

// What the runtime files a command's violations under. It compares only the
// first 100 characters, so the text itself would mix up long commands.
function violationKey(commandText: string): string {
  return createHash('sha256').update(commandText).digest('hex')
}

const reportedDenials = new WeakSet<object>()

/**
 * The connections the sandbox refused this command, each with its reason, that
 * no earlier call returned. Most programs print only a bare 403.
 */
function takeNetworkDenials(commandText: string): string[] {
  const store = callBaseSandboxMethod<{
    getViolationsForCommand?: (key: string) => { line: string }[]
  }>('getSandboxViolationStore', {})
  const denials = (
    store.getViolationsForCommand?.(violationKey(commandText)) ?? []
  ).filter(
    item =>
      item.line.startsWith('deny network-outbound') &&
      !reportedDenials.has(item),
  )
  for (const item of denials) reportedDenials.add(item)
  return [...new Set(denials.map(item => item.line))]
}

/**
 * Wrap command with sandbox, optionally specifying the shell to use
 */
async function wrapWithSandbox(
  command: string,
  binShell?: string,
  customConfig?: Partial<SandboxRuntimeConfig>,
  abortSignal?: AbortSignal,
  commandText?: string,
): Promise<string> {
  // If sandboxing is enabled, ensure initialization is complete
  if (isSandboxingEnabled()) {
    if (initializationPromise) {
      await initializationPromise
    }
    if (!initializationPromise || lastInitializationError) {
      throw new Error(
        lastInitializationError
          ? `Sandbox failed to initialize: ${lastInitializationError}`
          : 'Sandbox failed to initialize.',
      )
    }
  }

  // The wrappers move to a new directory when theirs has been removed.
  if (getShellGuardDir() !== deniedShellGuardDir) refreshConfig()

  assertReadDenyTargetsAreNotHardLinked(customConfig)

  return callBaseSandboxMethod<Promise<string>>(
    'wrapWithSandbox',
    Promise.resolve(command),
    command,
    binShell,
    customConfig,
    abortSignal,
    commandText === undefined
      ? undefined
      : { commandId: violationKey(commandText), commandText },
  )
}

/**
 * Initialize sandbox with log monitoring enabled by default
 */
async function initialize(
  sandboxAskCallback?: SandboxAskCallback,
): Promise<void> {
  // If already initializing or initialized, return the promise
  if (initializationPromise) {
    return initializationPromise
  }

  // Check if sandboxing is enabled in settings
  if (!isSandboxingEnabled()) {
    return
  }

  // Wrap the callback to enforce allowManagedDomainsOnly policy.
  // This ensures all code paths (REPL, print/SDK) are covered.
  const wrappedCallback: SandboxAskCallback | undefined = sandboxAskCallback
    ? async (hostPattern: NetworkHostPattern) => {
        const host =
          typeof hostPattern === 'string' ? hostPattern : hostPattern.host
        if (shouldAllowManagedSandboxDomainsOnly()) {
          logForDebugging(
            `[sandbox] Blocked network request to ${host ?? 'unknown'} (allowManagedDomainsOnly)`,
          )
          return false
        }
        if (isStrictSandboxAllowlist()) {
          logForDebugging(
            `[sandbox] Blocked network request to ${host ?? 'unknown'} (strictAllowlist)`,
          )
          return false
        }
        return sandboxAskCallback(hostPattern)
      }
    : undefined

  // Create the initialization promise synchronously (before any await) to prevent
  // race conditions where wrapWithSandbox() is called before the promise is assigned.
  lastInitializationError = undefined
  initializationPromise = (async () => {
    try {
      // Resolve worktree main repo path once before building config.
      // Worktree status doesn't change mid-session, so this is cached for all
      // subsequent refreshConfig() calls (which must be synchronous to avoid
      // race conditions where pending requests slip through with stale config).
      if (worktreeMainRepoPath === undefined) {
        worktreeMainRepoPath = await detectWorktreeMainRepoPath(getCwdState())
      }

      const settings = getSettings_DEPRECATED()
      const runtimeConfig = convertToSandboxRuntimeConfig(settings)

      // Log monitor is automatically enabled for macOS
      await callBaseSandboxMethod<Promise<void>>(
        'initialize',
        Promise.resolve(),
        runtimeConfig,
        wrappedCallback,
      )

      // Subscribe to settings changes to update sandbox config dynamically
      settingsSubscriptionCleanup = settingsChangeDetector.subscribe(() => {
        const settings = getSettings_DEPRECATED()
        const newConfig = convertToSandboxRuntimeConfig(settings)
        callBaseSandboxMethod<void>('updateConfig', undefined, newConfig)
        logForDebugging('Sandbox configuration updated from settings change')
      })
    } catch (error) {
      // Clear the promise on error so initialization can be retried
      initializationPromise = undefined
      lastInitializationError = errorMessage(error)

      // Log error but don't throw - let sandboxing fail gracefully
      logForDebugging(`Failed to initialize sandbox: ${lastInitializationError}`)
    }
  })()

  return initializationPromise
}

/**
 * Refresh sandbox config from current settings immediately
 * Call this after updating permissions to avoid race conditions
 */
function refreshConfig(): void {
  if (!isSandboxingEnabled()) return
  const settings = getSettings_DEPRECATED()
  const newConfig = convertToSandboxRuntimeConfig(settings)
  callBaseSandboxMethod<void>('updateConfig', undefined, newConfig)
}

/**
 * Reset sandbox state and clear memoized values
 */
async function reset(): Promise<void> {
  // Clean up settings subscription
  settingsSubscriptionCleanup?.()
  settingsSubscriptionCleanup = undefined
  worktreeMainRepoPath = undefined
  bareGitRepoScrubPaths.length = 0

  checkDependencies.cache.clear?.()
  isSupportedPlatform.cache.clear?.()
  initializationPromise = undefined
  lastInitializationError = undefined

  // Reset the base sandbox manager
  return callBaseSandboxMethod<Promise<void>>('reset', Promise.resolve())
}

/**
 * Add a command to the excluded commands list (commands that should not be sandboxed)
 * This is a Claude CLI-specific function that updates local settings.
 */
export function addToExcludedCommands(
  command: string,
  permissionUpdates?: Array<{
    type: string
    rules: Array<{ toolName: string; ruleContent?: string }>
  }>,
): string {
  const existingSettings = getSettingsForSource('localSettings')
  const existingExcludedCommands =
    existingSettings?.sandbox?.excludedCommands || []

  // Determine the command pattern to add
  // If there are suggestions with Bash rules, extract the pattern (e.g., "npm run test" from "npm run test:*")
  // Otherwise use the exact command
  let commandPattern: string = command

  if (permissionUpdates) {
    const bashSuggestions = permissionUpdates.filter(
      update =>
        update.type === 'addRules' &&
        update.rules.some(rule => rule.toolName === BASH_TOOL_NAME),
    )

    if (bashSuggestions.length > 0 && bashSuggestions[0]!.type === 'addRules') {
      const firstBashRule = bashSuggestions[0]!.rules.find(
        rule => rule.toolName === BASH_TOOL_NAME,
      )
      if (firstBashRule?.ruleContent) {
        // Extract pattern from Bash(command) or Bash(command:*) format
        const prefix = permissionRuleExtractPrefix(firstBashRule.ruleContent)
        commandPattern = prefix || firstBashRule.ruleContent
      }
    }
  }

  // Add to excludedCommands if not already present
  if (!existingExcludedCommands.includes(commandPattern)) {
    updateSettingsForSource('localSettings', {
      sandbox: {
        ...existingSettings?.sandbox,
        excludedCommands: [...existingExcludedCommands, commandPattern],
      },
    })
  }

  return commandPattern
}

// ============================================================================
// Export interface and implementation
// ============================================================================

export interface ISandboxManager {
  initialize(sandboxAskCallback?: SandboxAskCallback): Promise<void>
  isSupportedPlatform(): boolean
  isPlatformInEnabledList(): boolean
  getSandboxUnavailableReason(): string | undefined
  isSandboxingEnabled(): boolean
  isSandboxEnabledInSettings(): boolean
  checkDependencies(): SandboxDependencyCheck
  isAutoAllowBashIfSandboxedEnabled(): boolean
  areUnsandboxedCommandsAllowed(): boolean
  isSandboxRequired(): boolean
  areSandboxSettingsLockedByPolicy(): boolean
  setSandboxSettings(options: {
    enabled?: boolean
    autoAllowBashIfSandboxed?: boolean
    allowUnsandboxedCommands?: boolean
  }): Promise<void>
  getFsReadConfig(): FsReadRestrictionConfig
  getFsWriteConfig(): FsWriteRestrictionConfig
  getNetworkRestrictionConfig(): NetworkRestrictionConfig
  getAllowUnixSockets(): string[] | undefined
  getAllowLocalBinding(): boolean | undefined
  getIgnoreViolations(): IgnoreViolationsConfig | undefined
  getEnableWeakerNestedSandbox(): boolean | undefined
  getExcludedCommands(): string[]
  getProxyPort(): number | undefined
  getSocksProxyPort(): number | undefined
  getLinuxHttpSocketPath(): string | undefined
  getLinuxSocksSocketPath(): string | undefined
  waitForNetworkInitialization(): Promise<boolean>
  wrapWithSandbox(
    command: string,
    binShell?: string,
    customConfig?: Partial<SandboxRuntimeConfig>,
    abortSignal?: AbortSignal,
    commandText?: string,
  ): Promise<string>
  takeNetworkDenials(commandText: string): string[]
  cleanupAfterCommand(): void
  getSandboxViolationStore(): SandboxViolationStore
  annotateStderrWithSandboxFailures(command: string, stderr: string): string
  getLinuxGlobPatternWarnings(): string[]
  refreshConfig(): void
  reset(): Promise<void>
}

/**
 * Fallback implementation of SandboxViolationStore for when sandbox-runtime is not available.
 * The stub from sandbox-runtime is missing subscribe() and getTotalCount() methods.
 */
class FallbackSandboxViolationStore extends EventEmitter {
  private violations: SandboxViolationEvent[] = []

  subscribe(callback: (violations: SandboxViolationEvent[]) => void): () => void {
    const handler = (violations: SandboxViolationEvent[]) => callback(violations)
    this.on('change', handler)
    return () => this.off('change', handler)
  }

  get(): SandboxViolationEvent[] {
    return this.violations
  }

  getTotalCount(): number {
    return this.violations.length
  }

  add(_event: SandboxViolationEvent): void {
    // No-op in fallback - violations are not tracked without sandbox-runtime
  }

  clear(): void {
    this.violations = []
  }
}

const fallbackSandboxViolationStore = new FallbackSandboxViolationStore()
const missingRuntimeMethodWarnings = new Set<string>()
const require = createRequire(import.meta.url)
const SANDBOX_RUNTIME_COMPAT_METHODS = [
  'getFsReadConfig',
  'getFsWriteConfig',
  'getNetworkRestrictionConfig',
  'getIgnoreViolations',
  'getAllowUnixSockets',
  'getAllowLocalBinding',
  'getEnableWeakerNestedSandbox',
  'getProxyPort',
  'getSocksProxyPort',
  'getLinuxHttpSocketPath',
  'getLinuxSocksSocketPath',
  'waitForNetworkInitialization',
  'getSandboxViolationStore',
  'annotateStderrWithSandboxFailures',
  'cleanupAfterCommand',
] as const

function logMissingRuntimeMethod(name: string): void {
  if (missingRuntimeMethodWarnings.has(name)) {
    return
  }
  missingRuntimeMethodWarnings.add(name)
  logForDebugging(
    `sandbox-runtime compatibility fallback active for SandboxManager.${name}`,
    { level: 'warn' },
  )
}

function callBaseSandboxMethod<T>(
  name: string,
  fallback: T,
  ...args: unknown[]
): T {
  const method = BaseSandboxManager?.[name]
  if (typeof method !== 'function') {
    logMissingRuntimeMethod(name)
    return fallback
  }
  try {
    return method(...args)
  } catch (error) {
    logMissingRuntimeMethod(name)
    logForDebugging(
      `sandbox-runtime method SandboxManager.${name} failed, using compatibility fallback: ${errorMessage(error)}`,
      { level: 'warn' },
    )
    return fallback
  }
}

function getSafeFsReadConfig(): FsReadRestrictionConfig {
  return callBaseSandboxMethod('getFsReadConfig', {
    denyOnly: [],
    allowWithinDeny: [],
  })
}

function getSafeFsWriteConfig(): FsWriteRestrictionConfig {
  return callBaseSandboxMethod('getFsWriteConfig', {
    allowOnly: [],
    denyWithinAllow: [],
  })
}

function normalizeNetworkRestrictionConfig(
  config: NetworkRestrictionConfig | undefined,
): NetworkRestrictionConfig {
  if (config === undefined || config === null || typeof config !== 'object') {
    return {
      allowedHosts: [],
      deniedHosts: [],
    }
  }
  const raw = config as Record<string, unknown>
  return {
    ...config,
    allowedHosts: Array.isArray(raw.allowedHosts) ? raw.allowedHosts : [],
    deniedHosts: Array.isArray(raw.deniedHosts) ? raw.deniedHosts : [],
  }
}

function getSafeNetworkRestrictionConfig(): NetworkRestrictionConfig {
  return normalizeNetworkRestrictionConfig(
    callBaseSandboxMethod('getNetworkRestrictionConfig', undefined),
  )
}

export function getSandboxRuntimeCompatibility(): {
  compatible: boolean
  missingMethods: string[]
  version: string | null
  isStubRuntime: boolean
} {
  const missingMethods = SANDBOX_RUNTIME_COMPAT_METHODS.filter(
    name => typeof BaseSandboxManager?.[name] !== 'function',
  )
  let version: string | null = null
  try {
    const sandboxRuntimePackage = require('@anthropic-ai/sandbox-runtime/package.json')
    version =
      sandboxRuntimePackage &&
      typeof sandboxRuntimePackage.version === 'string'
        ? sandboxRuntimePackage.version
        : null
  } catch {
    version = null
  }
  const isStubRuntime =
    version === '0.0.0' &&
    SANDBOX_RUNTIME_COMPAT_METHODS.every(
      name => typeof BaseSandboxManager?.[name] !== 'function',
    )

  return {
    compatible: missingMethods.length === 0,
    missingMethods,
    // 0.0.0 is the placeholder shim version used by stub runtimes.
    // Treat it as "unknown" in user-facing diagnostics.
    version: version === '0.0.0' ? null : version,
    isStubRuntime,
  }
}

const MACOS_SANDBOX_EXEC_FAILURE_RE =
  /^(?:sandbox-exec: (?<refused>data object length \d+ exceeds maximum \(\d+\)|profile too large|Error reading string|(?<nested>sandbox_apply: Operation not permitted)|(?<vague>profile compilation failed|sandbox_apply: Invalid argument))|(?<aborted>Assertion failed: \(diff <= INSTR_JUMP_\w+\)))/m

function annotateMacOSSandboxExecFailure(stderr: string): string {
  if (getPlatform() !== 'macos' || !stderr) return stderr
  const match = stderr.match(MACOS_SANDBOX_EXEC_FAILURE_RE)
  if (!match) return stderr
  const detail = match.groups?.nested
    ? 'macOS sandbox-exec cannot start inside another sandbox; the command did not run.'
    : 'macOS sandbox-exec failed to compile or apply the sandbox profile; the command did not run.'
  return `${stderr}\n<sandbox_startup_error>\n${detail}\n</sandbox_startup_error>`
}

/**
 * Claude CLI sandbox manager - wraps sandbox-runtime with Claude-specific features
 */
export const SandboxManager: ISandboxManager = {
  // Custom implementations
  initialize,
  isSandboxingEnabled,
  isSandboxEnabledInSettings: getSandboxEnabledSetting,
  isPlatformInEnabledList,
  getSandboxUnavailableReason,
  isAutoAllowBashIfSandboxedEnabled,
  areUnsandboxedCommandsAllowed,
  isSandboxRequired,
  areSandboxSettingsLockedByPolicy,
  setSandboxSettings,
  getExcludedCommands,
  wrapWithSandbox,
  takeNetworkDenials,
  refreshConfig,
  reset,
  checkDependencies,

  // Forward to base sandbox manager
  getFsReadConfig: getSafeFsReadConfig,
  getFsWriteConfig: getSafeFsWriteConfig,
  getNetworkRestrictionConfig: getSafeNetworkRestrictionConfig,
  getIgnoreViolations: () =>
    callBaseSandboxMethod('getIgnoreViolations', undefined),
  getLinuxGlobPatternWarnings,
  isSupportedPlatform,
  getAllowUnixSockets: () =>
    callBaseSandboxMethod('getAllowUnixSockets', undefined),
  getAllowLocalBinding: () =>
    callBaseSandboxMethod('getAllowLocalBinding', undefined),
  getEnableWeakerNestedSandbox: () =>
    callBaseSandboxMethod('getEnableWeakerNestedSandbox', undefined),
  getProxyPort: () => callBaseSandboxMethod('getProxyPort', undefined),
  getSocksProxyPort: () =>
    callBaseSandboxMethod('getSocksProxyPort', undefined),
  getLinuxHttpSocketPath: () =>
    callBaseSandboxMethod('getLinuxHttpSocketPath', undefined),
  getLinuxSocksSocketPath: () =>
    callBaseSandboxMethod('getLinuxSocksSocketPath', undefined),
  waitForNetworkInitialization: () =>
    callBaseSandboxMethod('waitForNetworkInitialization', Promise.resolve(true)),
  getSandboxViolationStore: () =>
    callBaseSandboxMethod(
      'getSandboxViolationStore',
      fallbackSandboxViolationStore,
    ),
  annotateStderrWithSandboxFailures: (command: string, stderr: string): string =>
    annotateMacOSSandboxExecFailure(
      callBaseSandboxMethod(
        'annotateStderrWithSandboxFailures',
        stderr,
        command,
        stderr,
      ),
    ),
  cleanupAfterCommand: (): void => {
    callBaseSandboxMethod('cleanupAfterCommand', undefined)
    scrubBareGitRepoFiles()
  },
}

// ============================================================================
// Re-export types from sandbox-runtime
// ============================================================================

export type {
  SandboxAskCallback,
  SandboxDependencyCheck,
  FsReadRestrictionConfig,
  FsWriteRestrictionConfig,
  NetworkRestrictionConfig,
  NetworkHostPattern,
  SandboxViolationEvent,
  SandboxRuntimeConfig,
  IgnoreViolationsConfig,
}

export { SandboxViolationStore, SandboxRuntimeConfigSchema }
