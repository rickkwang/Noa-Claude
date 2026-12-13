import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'
import type { BunPlugin } from 'bun'
import { DEFAULT_FEATURES, getLauncherBootstrapCode } from './launcher-config.js'

const args = process.argv.slice(2)
const compile = args.includes('--compile')
const dev = args.includes('--dev')

// Flags whose gated modules are MISSING from this fork are omitted below —
// enabling them fails the bundle at resolve time (`bun run build:dev:full`
// is the canary).
//
// TRANSCRIPT_CLASSIFIER was the upstream flag for the auto-mode transcript
// classifier. In this fork that whole subsystem is re-gated under the dedicated
// AUTO_MODE flag (below), which ships enabled in the baseline build so shift+tab
// reaches auto mode. TRANSCRIPT_CLASSIFIER no longer gates anything.
//
// VOICE_MODE ships enabled in DEFAULT_FEATURES using Noa's native SoX/arecord
// local capture and pluggable STT backends (OpenAI-compatible Whisper API or
// local offline Whisper CLI).
//
// The remaining never-buildable flags (BG_SESSIONS, BRIDGE_MODE,
// COORDINATOR_MODE, DIRECT_CONNECT, FORK_SUBAGENT, KAIROS_GITHUB_WEBHOOKS,
// MCP_SKILLS, REVIEW_ARTIFACT, SSH_REMOTE, TEMPLATES, UDS_INBOX,
// WORKFLOW_SCRIPTS) have had their feature() branches deleted from source
// entirely — they no longer gate anything and are simply absent below.
// See FEATURES.md.
const fullExperimentalFeatures = [
  'AGENT_MEMORY_SNAPSHOT',
  'AUTO_MODE',
  'AGENT_TRIGGERS',
  'AUTO_THEME',
  'BASH_CLASSIFIER',
  'BUILTIN_EXPLORE_PLAN_AGENTS',
  'COMMIT_ATTRIBUTION',
  'CONNECTOR_TEXT',
  'EXTRACT_MEMORIES',
  'FILE_PERSISTENCE',
  'HARD_FAIL',
  'HISTORY_PICKER',
  'IS_LIBC_GLIBC',
  'IS_LIBC_MUSL',
  'KAIROS',
  'KAIROS_BRIEF',
  'KAIROS_CHANNELS',
  'KAIROS_PUSH_NOTIFICATION',
  'LODESTONE',
  'MCP_RICH_OUTPUT',
  'MESSAGE_ACTIONS',
  'MONITOR_TOOL',
  'POWERSHELL_AUTO_MODE',
  'PROMPT_CACHE_BREAK_DETECTION',
  'QUICK_SEARCH',
  'SHOT_STATS',
  'SKILL_IMPROVEMENT',
  'SLOW_OPERATION_LOGGING',
  'TEAMMEM',
  'TOKEN_BUDGET',
  'TREE_SITTER_BASH',
  'TREE_SITTER_BASH_SHADOW',
  'ULTRATHINK',
  'UNATTENDED_RETRY',
  'VERIFICATION_AGENT',
] as const

async function runCommand(cmd: string[]): Promise<string | null> {
  const proc = Bun.spawn({
    cmd,
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  const [stdout, stderr] = await Promise.all([
    proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(''),
    proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(''),
  ])

  const code = await proc.exited
  if (code !== 0) {
    return null
  }
  return stdout.trim() || null
}

async function getDevVersion(baseVersion: string): Promise<string> {
  const timestamp = new Date().toISOString()
  const date = timestamp.slice(0, 10).replaceAll('-', '')
  const time = timestamp.slice(11, 19).replaceAll(':', '')
  const sha = (await runCommand(['git', 'rev-parse', '--short=8', 'HEAD'])) ?? 'unknown'
  return `${baseVersion}-dev.${date}.t${time}.sha${sha}`
}

function getBundledReleaseNotes(): string {
  try {
    return readFileSync('./docs/release-notes.md', 'utf-8').trim()
  } catch {
    return ''
  }
}

const featureSet = new Set<string>(DEFAULT_FEATURES)

for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === '--feature-set' && args[i + 1]) {
    if (args[i + 1] === 'dev-full') {
      for (const feature of fullExperimentalFeatures) {
        featureSet.add(feature)
      }
    }
    i += 1
    continue
  }
  if (arg === '--feature-set=dev-full') {
    for (const feature of fullExperimentalFeatures) {
      featureSet.add(feature)
    }
    continue
  }
  if (arg === '--feature' && args[i + 1]) {
    featureSet.add(args[i + 1]!)
    i += 1
    continue
  }
  if (arg?.startsWith('--feature=')) {
    featureSet.add(arg.slice('--feature='.length))
  }
}

const features = [...featureSet]
const featureFlags: Record<string, boolean> = {}
for (const f of features) {
  featureFlags[f] = true
}

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8')) as {
  name: string
  version: string
}

const cliOutfile = dev ? './dist/cli-dev' : './dist/cli'
const bundleOutfile = dev ? './dist/main-dev.js' : './dist/main.js'
const outfile = bundleOutfile
const metadataOutfile = `${bundleOutfile}.meta.json`

const buildTime = new Date().toISOString()
const version = dev ? await getDevVersion(pkg.version) : pkg.version
let wroteBundleMetadata = false

const outDir = dirname(outfile)
if (outDir !== '.') {
  mkdirSync(outDir, { recursive: true })
}

// ── In-memory Bun plugin: replace feature() calls with boolean literals ──────
// Bun.build() API does not support --feature CLI flags. Rewriting source files
// on disk would risk corrupting src/ under concurrent builds or SIGKILL, so we
// transform matching src/ modules purely in memory via onLoad.

const featureCallRe = /\bfeature\(\s*['"](\w+)['"][,\s]*\)/gs
const featureImportRe = /import\s*\{[^}]*\bfeature\b[^}]*\}\s*from\s*['"]bun:bundle['"];?\s*\n?/g
const srcRootDir = realpathSync(resolve(import.meta.dirname ?? '.', 'src'))
const srcRootPrefix = srcRootDir + sep
const transformedFeatureFiles = new Set<string>()

const cliEntryAbsPath = realpathSync(resolve('./src/entrypoints/cli.tsx'))
const resolveCanonical = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

const launcherBootstrapPlugin: BunPlugin = {
  name: 'append-launcher-bootstrap',
  setup(build) {
    build.onLoad({ filter: /cli\.tsx$/ }, args => {
      if (resolveCanonical(args.path) !== cliEntryAbsPath) return
      let raw = readFileSync(args.path, 'utf-8')
      if (raw.includes('feature(')) {
        const replaced = raw
          .replace(featureImportRe, '')
          .replace(featureCallRe, (_match, name) =>
            String(featureFlags[name] ?? false),
          )
        if (replaced !== raw) {
          transformedFeatureFiles.add(args.path)
          raw = replaced
        }
      }
      return {
        contents: raw + '\n' + getLauncherBootstrapCode(),
        loader: 'tsx',
      }
    })
  },
}

const featureFlagsPlugin: BunPlugin = {
  name: 'inline-feature-flags',
  setup(build) {
    build.onLoad({ filter: /\.(ts|tsx)$/ }, args => {
      const canonical = resolveCanonical(args.path)
      if (!canonical.startsWith(srcRootPrefix)) return
      if (canonical === cliEntryAbsPath) return
      const raw = readFileSync(args.path, 'utf-8')
      if (!raw.includes('feature(')) return
      const contents = raw
        .replace(featureImportRe, '')
        .replace(featureCallRe, (_match, name) =>
          String(featureFlags[name] ?? false),
        )
      if (contents === raw) return
      transformedFeatureFiles.add(args.path)
      return {
        contents,
        loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts',
      }
    })
  },
}

// Staged code-split build directories, cleaned up in finally / signal handlers.
let compileSource: string | null = null
let compileSourceDir: string | null = null
let bundleStageDir: string | null = null

// Clean up temporary staging directories on abrupt termination
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (compileSourceDir) {
      rmSync(compileSourceDir, { recursive: true, force: true })
    }
    if (bundleStageDir) {
      rmSync(bundleStageDir, { recursive: true, force: true })
    }
    process.exit(signal === 'SIGINT' ? 130 : 143)
  })
}

const externals = [
  'sharp',
]

const defines: Record<string, string> = {
  // Always defined: left unset, the bundler resolves React's NODE_ENV switch to
  // the development build.
  'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'),
  'MACRO.VERSION': JSON.stringify(version),
  'MACRO.DISPLAY_VERSION': JSON.stringify(pkg.version),
  'MACRO.BUILD_TIME': JSON.stringify(buildTime),
  'MACRO.PACKAGE_URL': JSON.stringify(pkg.name),
  'MACRO.ISSUES_EXPLAINER': JSON.stringify(
    'report the issue at https://github.com/rickkwang/Noa-Claude/issues',
  ),
  'MACRO.VERSION_CHANGELOG': JSON.stringify(getBundledReleaseNotes()),
}

console.log('Building Noa Claude...')
console.log(`Version: ${version}`)
if (compile) {
  console.log(`Bundle output: ${bundleOutfile}`)
  console.log(`Binary output: ${cliOutfile}`)
} else {
  console.log(`Output: ${outfile}`)
}
console.log(`Compile: ${compile}`)
if (features.length > 0) {
  console.log(`Features: ${features.join(', ')}`)
}

// ── Bun plugin: stub missing optional modules ───────────────────────────────
const reactPackageRoots = {
  react: realpathSync(resolve('./node_modules/react')),
  reactReconciler: realpathSync(resolve('./node_modules/react-reconciler')),
}

function resolveReactAlias(specifier: string): string | null {
  const resolveExistingFile = (basePath: string): string => {
    if (existsSync(basePath)) {
      return basePath
    }
    if (existsSync(`${basePath}.js`)) {
      return `${basePath}.js`
    }
    return join(basePath, 'index.js')
  }

  if (specifier === 'react') {
    return join(reactPackageRoots.react, 'index.js')
  }
  if (specifier.startsWith('react/')) {
    return resolveExistingFile(
      join(reactPackageRoots.react, specifier.slice('react/'.length)),
    )
  }
  if (specifier === 'react-reconciler') {
    return join(reactPackageRoots.reactReconciler, 'index.js')
  }
  if (specifier.startsWith('react-reconciler/')) {
    return resolveExistingFile(
      join(
        reactPackageRoots.reactReconciler,
        specifier.slice('react-reconciler/'.length),
      ),
    )
  }
  return null
}

const dedupeReactPlugin: BunPlugin = {
  name: 'dedupe-react-runtime',
  setup(build) {
    build.onResolve(
      { filter: /^(react|react-reconciler)(\/.*)?$/ },
      args => {
        const aliasedPath = resolveReactAlias(args.path)
        if (!aliasedPath) {
          return
        }
        return { path: aliasedPath }
      },
    )
  },
}

const stubPlugin: BunPlugin = {
  name: 'stub-optional-modules',
  setup(build) {
    // Modules that may not be installed at build time
    const stubModules = [
      // ink pulls react-devtools-core in dev mode; not needed for prod bundle.
      'react-devtools-core',
    ]

    for (const mod of stubModules) {
      build.onResolve({ filter: new RegExp(`^${mod}$`) }, () => ({
        path: mod,
        namespace: 'optional-stub',
      }))
    }

    build.onLoad({ filter: /.*/, namespace: 'optional-stub' }, () => ({
      contents: `
const noop = () => null;
const handler = {
  get(_, prop) {
    if (prop === '__esModule') return true;
    if (prop === 'default') return new Proxy({}, handler);
    return noop;
  }
};
const stub = new Proxy(noop, handler);
export default stub;
export const __stub = true;
`,
      loader: 'js',
    }))
  },
}

// Convert --define flags for Bun.build API
const defineEntries: Record<string, string> = {}
for (const [key, value] of Object.entries(defines)) {
  defineEntries[key] = value
}

const bundleOptions = {
  // The bootstrap, not main.tsx: its static import graph is empty, so the
  // bundler wraps everything behind it in lazy init functions and fast paths
  // such as --version return without evaluating the CLI.
  entrypoints: ['./src/entrypoints/cli.tsx'],
  target: 'bun',
  format: 'esm',
  external: externals,
  define: defineEntries,
  // Bun's default loader for .md is 'html' (markdown→HTML). Bundled skills
  // such as verify import .md files expecting raw markdown text, so force
  // the text loader.
  loader: { '.md': 'text' },
  plugins: [launcherBootstrapPlugin, featureFlagsPlugin, dedupeReactPlugin, stubPlugin],
} satisfies Parameters<typeof Bun.build>[0]

const chunkSubdir = dev ? 'chunks-dev' : 'chunks'
const chunkOutDir = join(dirname(resolve(outfile)), chunkSubdir)

try {
  // Stage the code-split build into a temporary directory inside dist/ first:
  // - Failed builds never corrupt the existing dist/main.js or dist/chunks/.
  // - Content-hashed chunks are published into dist/chunks/ BEFORE atomically
  //   renaming the new entry file into place, so concurrent builds and running
  //   `noa` processes never lose chunks mid-flight.
  bundleStageDir = mkdtempSync(join(dirname(resolve(outfile)), '.bundle-'))
  const result = await Bun.build({
    ...bundleOptions,
    outdir: bundleStageDir,
    splitting: true,
    minify: !dev,
    naming: {
      entry: dev ? 'main-dev.js' : 'main.js',
      chunk: `${chunkSubdir}/[name]-[hash].js`,
    },
  })

  if (!result.success) {
    console.error('Build failed:')
    for (const log of result.logs) {
      console.error(log)
    }
    throw new Error('Bundle build failed')
  }

  const outputFile = result.outputs.find(o => o.kind === 'entry-point')
  if (!outputFile) {
    throw new Error('No entry-point output found')
  }

  mkdirSync(chunkOutDir, { recursive: true })
  const chunks = result.outputs.filter(o => o.kind === 'chunk')
  const emittedChunkNames = chunks.map(c => basename(c.path)).sort()
  const activeChunkSet = new Set(emittedChunkNames)
  for (const chunk of chunks) {
    const dest = join(chunkOutDir, basename(chunk.path))
    if (!existsSync(dest)) {
      try {
        renameSync(chunk.path, dest)
      } catch {
        copyFileSync(chunk.path, dest)
      }
    }
  }

  const expectedPath = resolve(outfile)
  renameSync(outputFile.path, expectedPath)
  chmodSync(expectedPath, 0o755)

  // Prune unreferenced chunks older than a 5-minute grace window so dist/chunks
  // does not grow unbounded across builds while concurrent/recent processes
  // keep their active chunks intact.
  const staleCutoffMs = Date.now() - 5 * 60_000
  for (const name of readdirSync(chunkOutDir)) {
    if (activeChunkSet.has(name)) continue
    const full = join(chunkOutDir, name)
    try {
      if (statSync(full).mtimeMs < staleCutoffMs) {
        rmSync(full, { force: true })
      }
    } catch {
      // Already removed by a concurrent build
    }
  }

  console.log(
    `Build complete: ${outfile} (${(statSync(expectedPath).size / 1e3).toFixed(1)}KB entry + ${chunks.length} chunks)`,
  )

  // The compile pass below is fed an unminified split build: feeding Bun's
  // minified output back through `compile: true` mis-hoists a binding, and the
  // binary dies on the first real command with "Cannot access 'X' before
  // initialization" while `-h`/`--version` still work. Minifying inside the
  // compile pass instead produces a working binary of the same size.
  if (compile) {
    compileSourceDir = mkdtempSync(join(outDir, '.compile-src-'))
    const splitResult = await Bun.build({
      ...bundleOptions,
      outdir: compileSourceDir,
      splitting: true,
    })
    if (!splitResult.success) {
      for (const log of splitResult.logs) {
        console.error(log)
      }
      throw new Error('Split build failed')
    }
    const splitEntry = splitResult.outputs.find(o => o.kind === 'entry-point')
    if (!splitEntry) {
      throw new Error('No split entry-point output found')
    }
    compileSource = splitEntry.path
  }

  writeFileSync(
    resolve(metadataOutfile),
    JSON.stringify(
      {
        version,
        displayVersion: pkg.version,
        dev,
        buildTime,
        chunks: emittedChunkNames,
      },
      null,
      2,
    ) + '\n',
  )
  wroteBundleMetadata = true

  if (compileSource) {
    // A plain compiled binary starts no faster than the bundle (measured: both
    // ~0.28s for `-h`) — the win is `bytecode: true`, which moves JSC's parse
    // of the bundle off the launch path: ~0.28s -> ~0.12s, matching upstream.
    const compileResult = await Bun.build({
      entrypoints: [compileSource],
      target: 'bun',
      format: 'esm',
      external: externals,
      plugins: [dedupeReactPlugin, stubPlugin],
      // An explicit outfile, not outdir: the binary would otherwise be named
      // after the split entry (`cli`), so a dev compile would land on — and
      // then be renamed away from — the production dist/cli.
      compile: { outfile: resolve(cliOutfile) },
      splitting: true,
      bytecode: true,
      // Same reason dist/main.js stays unminified in dev builds: real names in
      // stack traces.
      minify: !dev,
    })

    // Bun reports success even when the .jsc step fails (oven-sh/bun#15528),
    // which would silently ship a binary without the startup win.
    const bytecodeFailure = compileResult.logs.find(log =>
      String(log?.message ?? log).includes('bytecode'),
    )
    if (bytecodeFailure) {
      console.error(bytecodeFailure)
      throw new Error('Bytecode generation failed')
    }

    if (!compileResult.success) {
      console.error('Compile failed:')
      for (const log of compileResult.logs) {
        console.error(log)
      }
      throw new Error('Binary compile failed')
    }

    const compileOutput = compileResult.outputs.find(o => o.kind === 'entry-point')
    if (!compileOutput) {
      throw new Error('No compile output found')
    }

    // Bun.build with compile:true emits a native binary. Use fs.rename
    // (not readFileSync/writeFileSync) to avoid corrupting the Mach-O/ELF format.
    const compileActualPath = compileOutput.path
    const compileExpectedPath = resolve(cliOutfile)
    if (compileActualPath !== compileExpectedPath) {
      renameSync(compileActualPath, compileExpectedPath)
    }

    if (!existsSync(cliOutfile)) {
      throw new Error(`Compiled binary missing: ${cliOutfile}`)
    }
    chmodSync(cliOutfile, 0o755)
    console.log(`Built standalone binary: ${cliOutfile}`)
  }
} finally {
  if (compileSourceDir) {
    rmSync(compileSourceDir, { recursive: true, force: true })
  }
  if (bundleStageDir) {
    rmSync(bundleStageDir, { recursive: true, force: true })
  }
  if (wroteBundleMetadata) {
    const touchedAt = new Date()
    for (const generatedPath of [outfile, metadataOutfile]) {
      if (existsSync(generatedPath)) {
        utimesSync(generatedPath, touchedAt, touchedAt)
      }
    }
  }
  if (transformedFeatureFiles.size > 0) {
    console.log(`  🔄 feature-flags: inlined ${transformedFeatureFiles.size} files in memory`)
  }
  // A build without --compile leaves dist/cli behind at its old revision, and
  // nothing at run time detects that — anyone whose `noa` points at the binary
  // silently keeps running the previous build.
  if (
    !compile &&
    existsSync(cliOutfile) &&
    existsSync(outfile) &&
    statSync(cliOutfile).mtimeMs < statSync(outfile).mtimeMs
  ) {
    console.warn(
      `  ⚠️  ${cliOutfile} is now older than ${outfile}; run \`bun run compile${dev ? ':dev' : ''}\` to refresh the binary`,
    )
  }
}
