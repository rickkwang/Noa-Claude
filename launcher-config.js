import { homedir } from 'os';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { getOauthGlobalConfigFilename } from './src/constants/oauthConfigPath.js';

const pkg = JSON.parse(
  readFileSync(join(import.meta.dirname, 'package.json'), 'utf-8'),
);

export const DIAGNOSTIC_ERROR_CODES = {
  CONFIG_ERROR: 'CONFIG_ERROR',
  AUTH_ERROR: 'AUTH_ERROR',
  MCP_TIMEOUT: 'MCP_TIMEOUT',
  MCP_CONNECT_ERROR: 'MCP_CONNECT_ERROR',
  SANDBOX_UNAVAILABLE: 'SANDBOX_UNAVAILABLE',
  RUNTIME_COMPAT_ERROR: 'RUNTIME_COMPAT_ERROR',
};

export function formatDiagnosticError(code, message) {
  return `[${code}] ${message}`;
}

export const PRODUCT_DIR_BASENAME = '.noa';

export const DEFAULT_PRODUCT_DIR =
  process.env.CLAUDE_CODE_PRODUCT_DIR ?? join(homedir(), PRODUCT_DIR_BASENAME);

// Precedence: an explicit CLAUDE_CODE_PRODUCT_DIR (this fork's "put the whole
// product here" knob, used to isolate child processes) beats CLAUDE_CONFIG_DIR,
// which beats the default. CLAUDE_CONFIG_DIR is honoured at all because
// getClaudeConfigHomeDir() (src/utils/envUtils.ts) honours it: the launcher
// used to overwrite the caller's value with the product dir, so
// `CLAUDE_CONFIG_DIR=/tmp/x noa ...` silently kept reading ~/.noa. It is
// checked second because applyLauncherDefaults() exports CLAUDE_CONFIG_DIR
// into the environment, so a child process inherits one it never asked for —
// only PRODUCT_DIR can be trusted as deliberate isolation there.
export const DEFAULT_CONFIG_DIR =
  process.env.CLAUDE_CODE_PRODUCT_DIR ??
  process.env.CLAUDE_CONFIG_DIR ??
  DEFAULT_PRODUCT_DIR;

// Feature flags the baseline build turns on. `bun run dev:source` passes the
// same set as `--feature=` flags (check:conventions keeps them in step);
// without them every feature() is false when running from source. It also
// turns off Bun's runtime transpiler cache, whose entries ignore those flags.
export const DEFAULT_FEATURES = [
  'AUTO_THEME',
  'BUILTIN_EXPLORE_PLAN_AGENTS',
  'AUTO_MODE',
  'MONITOR_TOOL',
  'AGENT_TRIGGERS',
  'EXTRACT_MEMORIES',
  'VERIFICATION_AGENT',
  'VOICE_MODE',
];

export const DEFAULT_CACHE_DIR =
  process.env.CLAUDE_CODE_CACHE_DIR ?? join(DEFAULT_PRODUCT_DIR, 'cache');

export const PRODUCT_SETTINGS_PATH = join(DEFAULT_CONFIG_DIR, 'settings.json');
const PRODUCT_GLOBAL_CONFIG_PATH = join(
  DEFAULT_CONFIG_DIR,
  getOauthGlobalConfigFilename(process.env, false),
);

export const LAUNCHER_MACRO = {
  VERSION: pkg.version,
  DISPLAY_VERSION: pkg.version,
  BUILD_TIME: '',
  ISSUES_EXPLAINER: 'report the issue at https://github.com/rickkwang/Noa-Claude/issues',
  PACKAGE_URL: '@rickkwang/noa-claude',
  DISTRIBUTION: 'curl',
};

function ensureDirectory(path) {
  mkdirSync(path, { recursive: true });
}

function ensureSettingsFile() {
  if (!existsSync(PRODUCT_SETTINGS_PATH)) {
    // env.ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN land here; later writes
    // preserve whatever mode the file is created with.
    writeFileSync(PRODUCT_SETTINGS_PATH, '{}\n', { mode: 0o600 });
  }
}

function safeReadJsonFile(path, label) {
  try {
    const raw = readFileSync(path, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.CONFIG_ERROR,
        `Invalid ${label} at ${path}: ${error?.message ?? error}`,
      ),
    );
  }
}

function getSettingString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isTruthyEnv(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').toLowerCase().trim());
}

function isBareLaunch(argv = process.argv) {
  return argv.includes('--bare') || isTruthyEnv(process.env.CLAUDE_CODE_SIMPLE);
}

export function getResolvedLauncherConfig({ skipGlobalConfig = false } = {}) {
  const settings = safeReadJsonFile(PRODUCT_SETTINGS_PATH, 'product settings');
  const globalConfig = skipGlobalConfig
    ? {}
    : safeReadJsonFile(PRODUCT_GLOBAL_CONFIG_PATH, 'product config');
  // Older installs predate launcherProvider. Preserve their authenticated
  // first-party route until the next successful login/logout writes an
  // explicit marker; thereafter oauthAccount is no longer consulted.
  const persistedLauncherProvider = globalConfig?.launcherProvider;
  if (
    persistedLauncherProvider !== undefined &&
    persistedLauncherProvider !== 'anthropic' &&
    persistedLauncherProvider !== 'product-default'
  ) {
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.CONFIG_ERROR,
        `Invalid launcherProvider in ${PRODUCT_GLOBAL_CONFIG_PATH}`,
      ),
    );
  }
  const launcherProvider =
    persistedLauncherProvider === 'anthropic' ||
    (persistedLauncherProvider === undefined && globalConfig?.oauthAccount)
      ? 'anthropic'
      : 'product-default';
  // --bare reads only the caller's env (and --settings), never settings.json env,
  // matching the official CLI.
  const bare = isBareLaunch();
  const settingsEnv =
    !bare && settings && typeof settings === 'object' && settings.env && typeof settings.env === 'object'
      ? settings.env
      : {};

  const settingsBaseUrl = getSettingString(settingsEnv.ANTHROPIC_BASE_URL);
  const configuredBaseUrl =
    settingsBaseUrl ?? getSettingString(process.env.ANTHROPIC_BASE_URL);
  const settingsApiKey = getSettingString(settingsEnv.ANTHROPIC_API_KEY);
  const apiKey =
    settingsApiKey ?? getSettingString(process.env.ANTHROPIC_API_KEY);
  const settingsAuthToken = getSettingString(settingsEnv.ANTHROPIC_AUTH_TOKEN);
  const authToken =
    settingsAuthToken ?? getSettingString(process.env.ANTHROPIC_AUTH_TOKEN);
  // Same as the official CLI: no third-party base URL or model unless configured.
  const apiBaseUrl = configuredBaseUrl;
  const model =
    (bare ? undefined : getSettingString(settings.model)) ??
    getSettingString(process.env.ANTHROPIC_MODEL);

  return {
    apiBaseUrl,
    apiKey,
    authToken,
    apiBaseUrlSource: settingsBaseUrl ? PRODUCT_SETTINGS_PATH : 'environment',
    apiKeySource: settingsApiKey ? PRODUCT_SETTINGS_PATH : 'environment',
    authTokenSource: settingsAuthToken ? PRODUCT_SETTINGS_PATH : 'environment',
    model,
    settings,
    settingsEnv,
    launcherProvider,
  };
}

function hasSavedProviderRoute(argv = process.argv) {
  if (isBareLaunch(argv)) return false;
  const pinned = process.env.NOA_CLAUDE_PROVIDER_PROFILE?.trim();
  if (pinned === '__anthropic__') return false;
  let profiles;
  try {
    profiles = safeReadJsonFile(join(DEFAULT_CONFIG_DIR, 'provider-profiles.json'), 'provider profiles');
  } catch {
    return false;
  }
  if (!Array.isArray(profiles)) return false;
  // Matches src/utils/providerProfile.ts: a valid pinned profile wins, else fall back to the active profile.
  if (pinned && profiles.some(profile => getSettingString(profile?.id) === pinned)) return true;
  return profiles.some(profile => getSettingString(profile?.id) && profile.active === true);
}

export function validateLauncherConfiguration(
  argv = process.argv,
  resolved = getResolvedLauncherConfig(),
) {
  const {
    apiBaseUrl,
    apiKey,
    authToken,
    launcherProvider,
    apiBaseUrlSource = PRODUCT_SETTINGS_PATH,
    apiKeySource = PRODUCT_SETTINGS_PATH,
    authTokenSource = PRODUCT_SETTINGS_PATH,
  } = resolved;
  const commandLine = argv.slice(2);
  const isNonInteractive =
    commandLine.includes('-p') || commandLine.includes('--print');
  const isInfoOnly =
    commandLine.includes('-h') ||
    commandLine.includes('--help') ||
    commandLine.includes('-v') ||
    commandLine.includes('-V') ||
    commandLine.includes('--version');

  if (apiBaseUrl) {
    try {
      new URL(apiBaseUrl);
    } catch (error) {
      throw new Error(
        formatDiagnosticError(
          DIAGNOSTIC_ERROR_CODES.CONFIG_ERROR,
          `Invalid ANTHROPIC_BASE_URL in ${apiBaseUrlSource}: ${error?.message ?? error}`,
        ),
      );
    }
  }

  if (apiKey?.includes('<SECRET_TOKEN_PLACEHOLDER>')) {
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.CONFIG_ERROR,
        `ANTHROPIC_API_KEY in ${apiKeySource} still contains a placeholder value`,
      ),
    );
  }

  if (authToken?.includes('<SECRET_TOKEN_PLACEHOLDER>')) {
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.CONFIG_ERROR,
        `ANTHROPIC_AUTH_TOKEN in ${authTokenSource} still contains a placeholder value`,
      ),
    );
  }

  if (authToken && !apiBaseUrl) {
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.AUTH_ERROR,
        'ANTHROPIC_AUTH_TOKEN requires ANTHROPIC_BASE_URL; refusing to guess a destination for a Bearer credential.',
      ),
    );
  }

  if (
    !isInfoOnly &&
    isNonInteractive &&
    !apiKey &&
    !authToken &&
    launcherProvider !== 'anthropic' &&
    !hasSavedProviderRoute(argv)
  ) {
    throw new Error(
      formatDiagnosticError(
        DIAGNOSTIC_ERROR_CODES.AUTH_ERROR,
        isBareLaunch(argv)
          ? 'Missing API credentials. --bare reads ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN from the environment (or apiKeyHelper from --settings), not settings.json'
          : `Missing API credentials. Set env.ANTHROPIC_API_KEY or env.ANTHROPIC_AUTH_TOKEN in ${PRODUCT_SETTINGS_PATH}`,
      ),
    );
  }
}

export function applyLauncherDefaults(options = {}) {
  ensureDirectory(DEFAULT_CONFIG_DIR);
  ensureDirectory(DEFAULT_CACHE_DIR);
  ensureSettingsFile();

  process.env.CLAUDE_CODE_PRODUCT_DIR = DEFAULT_PRODUCT_DIR;
  process.env.CLAUDE_CONFIG_DIR = DEFAULT_CONFIG_DIR;
  process.env.CLAUDE_CODE_CACHE_DIR = DEFAULT_CACHE_DIR;

  const resolved = getResolvedLauncherConfig(options);
  const { apiBaseUrl, apiKey, authToken, model } = resolved;
  if (apiBaseUrl) {
    process.env.ANTHROPIC_BASE_URL = apiBaseUrl;
  }
  if (model) {
    process.env.ANTHROPIC_MODEL = model;
  }
  if (apiKey) {
    process.env.ANTHROPIC_API_KEY = apiKey;
  }
  if (authToken) {
    process.env.ANTHROPIC_AUTH_TOKEN = authToken;
  }
  return resolved;
}

/**
 * The env-resolution half of the bundle bootstrap, exported on its own so it
 * can be executed and asserted on (src/test/launcherConfig.test.ts). Keeping it
 * inside getLauncherBootstrapCode() left it untestable — the surrounding block
 * calls main() — and a broken precedence rule here passed the entire suite.
 *
 * Self-contained: it resolves the home directory through os.homedir() at run
 * time. Reading HOME/USERPROFILE directly is not equivalent — os.homedir()
 * falls back to the passwd entry, so it still answers when HOME is unset,
 * where the env-only form produced a relative `.noa` and scattered config into
 * whatever directory the process happened to start in.
 */
export function getLauncherEnvBootstrapCode() {
  return `
  const { homedir } = await import('node:os');
  const { join } = await import('node:path');
  const explicitProductDir = process.env.CLAUDE_CODE_PRODUCT_DIR;
  const explicitConfigDir = process.env.CLAUDE_CONFIG_DIR;
  const home = homedir();
  const defaultProductDir = home ? join(home, ${JSON.stringify(PRODUCT_DIR_BASENAME)}) : null;
  // Same precedence as DEFAULT_CONFIG_DIR in launcher-config.js, so running the
  // bundle directly and running it through bin/noa.js resolve alike.
  const configDir = explicitProductDir ?? explicitConfigDir ?? defaultProductDir;
  if (!configDir) {
    console.error(
      '[CONFIG_ERROR] Cannot resolve a home directory. Set CLAUDE_CONFIG_DIR or CLAUDE_CODE_PRODUCT_DIR.',
    );
    process.exit(1);
  }
  process.env.CLAUDE_CODE_PRODUCT_DIR ??= defaultProductDir ?? configDir;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  process.env.CLAUDE_CODE_CACHE_DIR ??= join(process.env.CLAUDE_CODE_PRODUCT_DIR, 'cache');
`;
}

export function getLauncherBootstrapCode() {
  // Paths are resolved when the bundle RUNS, not when it is built: baking
  // absolutes into dist/main.js pinned every copy of the artifact to the build
  // machine's home directory.
  return `
if (import.meta.main) {
  const versionOnly = process.argv.length === 3 && ['--version', '-v', '-V'].includes(process.argv[2]);
  if (!versionOnly) {
${getLauncherEnvBootstrapCode()}
  }
  globalThis.MACRO = ${JSON.stringify(LAUNCHER_MACRO, null, 2)};
  bootstrapCli().catch(e => {
    console.error('Fatal error:', e);
    process.exit(1);
  });
}
`;
}
