/**
 * Sandbox types for the Claude Code Agent SDK
 *
 * This file is the single source of truth for sandbox configuration types.
 * Both the SDK and the settings validation import from here.
 */

import { z } from 'zod/v4'
import { lazySchema } from '../utils/lazySchema.js'

const SandboxCredentialModeSchema = z.enum(['deny', 'mask'])
const SandboxExtractNoMatchSchema = z.enum(['warn', 'deny', 'error'])
const SandboxSigv4PolicySchema = z.enum(['deny', 'passthrough'])
const SandboxEnvVarNameSchema = z
  .string()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'Environment variable name must start with a letter or underscore and contain only letters, digits, and underscores',
  )

/**
 * TLS-termination configuration schema for sandbox network proxy.
 */
export const SandboxTlsTerminateConfigSchema = lazySchema(() =>
  z
    .object({
      caCertPath: z.string().min(1).optional(),
      caKeyPath: z.string().min(1).optional(),
      excludeDomains: z.array(z.string()).optional(),
      extraCaCertPaths: z.array(z.string().min(1)).optional(),
      maxTunnels: z.number().int().min(1).max(65536).optional(),
      handshakeTimeoutMs: z.number().int().min(100).max(600000).optional(),
    })
    .refine(o => !o.caCertPath === !o.caKeyPath, {
      message: 'caCertPath and caKeyPath must be provided together',
    }),
)

/**
 * Credential handling configuration schema for sandbox.
 */
export const SandboxCredentialsConfigSchema = lazySchema(() =>
  z
    .object({
      preset: z
        .enum(['standard', 'none'])
        .optional()
        .describe(
          'Optional credential deny preset. "standard" adds common local credential paths (~/.ssh, ~/.aws, ~/.gnupg, ~/.kube, ~/.npmrc, etc.) with mode "deny". Default: "none".',
        ),
      files: z
        .array(
          z
            .object({
              path: z.string().min(1),
              mode: SandboxCredentialModeSchema,
              extract: z.string().min(1).optional(),
              onExtractNoMatch: SandboxExtractNoMatchSchema.optional(),
              decode: z.enum(['jwt']).optional(),
              maskClaims: z.array(z.string().min(1)).min(1).optional(),
              maskDuplicates: z.boolean().optional(),
              injectHosts: z.array(z.string()).optional(),
            })
            .refine(o => !o.maskClaims || o.decode !== undefined, {
              message: 'maskClaims requires decode to be set',
            }),
        )
        .optional(),
      envVars: z
        .array(
          z
            .object({
              name: SandboxEnvVarNameSchema,
              mode: SandboxCredentialModeSchema,
              extract: z.string().min(1).optional(),
              onExtractNoMatch: SandboxExtractNoMatchSchema.optional(),
              decode: z.enum(['jwt']).optional(),
              maskClaims: z.array(z.string().min(1)).min(1).optional(),
              injectHosts: z.array(z.string()).optional(),
            })
            .refine(o => !o.maskClaims || o.decode !== undefined, {
              message: 'maskClaims requires decode to be set',
            }),
        )
        .optional(),
      allowPlaintextInject: z.boolean().optional(),
      awsPairs: z
        .array(
          z
            .object({
              accessKeyIdVar: SandboxEnvVarNameSchema,
              secretAccessKeyVar: SandboxEnvVarNameSchema,
              sessionTokenVar: SandboxEnvVarNameSchema.optional(),
            })
            .strict(),
        )
        .optional(),
      sigv4: z
        .object({
          streaming: SandboxSigv4PolicySchema.optional(),
          presigned: SandboxSigv4PolicySchema.optional(),
          sigv4a: SandboxSigv4PolicySchema.optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
)

/**
 * Network configuration schema for sandbox.
 */
export const SandboxNetworkConfigSchema = lazySchema(() =>
  z
    .object({
      allowedDomains: z.array(z.string()).optional(),
      deniedDomains: z.array(z.string()).optional(),
      strictAllowlist: z
        .boolean()
        .optional()
        .describe(
          'When true in user, --settings or managed settings, allowedDomains and WebFetch(domain:...) allow rules from project and local settings are ignored, ' +
            'and requests to hosts outside the allowlist are refused without a prompt or classifier review. A project or local file cannot set it.',
        ),
      allowManagedDomainsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), only allowedDomains and WebFetch(domain:...) allow rules from managed settings are respected. ' +
            'User, project, local, and flag settings domains are ignored. Denied domains are still respected from all sources.',
        ),
      allowUnixSockets: z
        .array(z.string())
        .optional()
        .describe(
          'macOS only: Unix socket paths to allow. Ignored on Linux (seccomp cannot filter by path).',
        ),
      allowAllUnixSockets: z
        .boolean()
        .optional()
        .describe(
          'If true, allow all Unix sockets (disables blocking on both platforms).',
        ),
      allowLocalBinding: z.boolean().optional(),
      allowLocalPorts: z
        .array(z.number().int().min(1).max(65535))
        .optional()
        .describe(
          'Localhost TCP ports that sandboxed commands may connect to without opening all local bindings.',
        ),
      allowMachLookup: z
        .array(z.string())
        .optional()
        .describe(
          'macOS only: Additional Mach/XPC service names (or prefix ending with *) allowed for mach-lookup.',
        ),
      httpProxyPort: z.number().optional(),
      socksProxyPort: z.number().optional(),
      tlsTerminate: SandboxTlsTerminateConfigSchema().optional(),
    })
    .optional(),
)

/**
 * Filesystem configuration schema for sandbox.
 */
export const SandboxFilesystemConfigSchema = lazySchema(() =>
  z
    .object({
      allowWrite: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to allow writing within the sandbox. ' +
            'Merged with paths from Edit(...) allow permission rules.',
        ),
      denyWrite: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to deny writing within the sandbox. ' +
            'Merged with paths from Edit(...) deny permission rules.',
        ),
      denyRead: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to deny reading within the sandbox. ' +
            'Merged with paths from Read(...) deny permission rules.',
        ),
      allowRead: z
        .array(z.string())
        .optional()
        .describe(
          'Paths to re-allow reading within denyRead regions. ' +
            'Takes precedence over denyRead for matching paths.',
        ),
      allowManagedReadPathsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (set in managed settings), only allowRead paths from policySettings are used.',
        ),
      allowGitConfig: z
        .boolean()
        .optional()
        .describe(
          'Allow writes to .git/config within writable directories. Default: false.',
        ),
      disabled: z
        .boolean()
        .optional()
        .describe(
          'Disable filesystem confinement while keeping other sandbox restrictions active. Default: false.',
        ),
    })
    .optional(),
)

/**
 * Sandbox settings schema.
 */
export const SandboxSettingsSchema = lazySchema(() =>
  z
    .object({
      enabled: z.boolean().optional(),
      failIfUnavailable: z
        .boolean()
        .optional()
        .describe(
          'Exit with an error at startup if sandbox.enabled is true but the sandbox cannot start ' +
            '(missing dependencies, unsupported platform, or platform not in enabledPlatforms). ' +
            'When false (default), a warning is shown and commands run unsandboxed. ' +
            'Intended for managed-settings deployments that require sandboxing as a hard gate.',
        ),
      // Note: enabledPlatforms is an undocumented setting read via .passthrough()
      // It restricts sandboxing to specific platforms (e.g., ["macos"]).
      //
      // Added to unblock NVIDIA enterprise rollout: they want to enable
      // autoAllowBashIfSandboxed but only on macOS initially, since Linux/WSL
      // sandbox support is newer and less battle-tested. This allows them to
      // set enabledPlatforms: ["macos"] to disable sandbox (and auto-allow)
      // on other platforms until they're ready to expand.
      autoAllowBashIfSandboxed: z.boolean().optional(),
      allowUnsandboxedCommands: z
        .boolean()
        .optional()
        .describe(
          'Allow commands to run outside the sandbox via the dangerouslyDisableSandbox parameter. ' +
            'When false, the dangerouslyDisableSandbox parameter is completely ignored and all commands must run sandboxed. ' +
            'Default: true.',
        ),
      network: SandboxNetworkConfigSchema(),
      filesystem: SandboxFilesystemConfigSchema(),
      credentials: SandboxCredentialsConfigSchema().optional(),
      ignoreViolations: z.record(z.string(), z.array(z.string())).optional(),
      enableWeakerNestedSandbox: z.boolean().optional(),
      enableWeakerNetworkIsolation: z
        .boolean()
        .optional()
        .describe(
          'macOS only: Allow access to com.apple.trustd.agent in the sandbox. ' +
            'Needed for Go-based CLI tools (gh, gcloud, terraform, etc.) to verify TLS certificates ' +
            'when using httpProxyPort with a MITM proxy and custom CA. ' +
            '**Reduces security** — opens a potential data exfiltration vector through the trustd service. Default: false',
        ),
      allowAppleEvents: z
        .boolean()
        .optional()
        .describe(
          'macOS only: Allow Apple Events and Launch Services open requests (open/osascript) inside the sandbox. Default: false.',
        ),
      excludedCommands: z.array(z.string()).optional(),
      ripgrep: z
        .object({
          command: z.string(),
          args: z.array(z.string()).optional(),
        })
        .optional()
        .describe('Custom ripgrep configuration for bundled ripgrep support'),
    })
    .passthrough(),
)

// Inferred types from schemas
export type SandboxSettings = z.infer<ReturnType<typeof SandboxSettingsSchema>>
export type SandboxNetworkConfig = NonNullable<
  z.infer<ReturnType<typeof SandboxNetworkConfigSchema>>
>
export type SandboxFilesystemConfig = NonNullable<
  z.infer<ReturnType<typeof SandboxFilesystemConfigSchema>>
>
export type SandboxIgnoreViolations = NonNullable<
  SandboxSettings['ignoreViolations']
>
export type SandboxTlsTerminateConfig = z.infer<
  ReturnType<typeof SandboxTlsTerminateConfigSchema>
>
export type SandboxCredentialsConfig = z.infer<
  ReturnType<typeof SandboxCredentialsConfigSchema>
>
