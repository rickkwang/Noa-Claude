#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import ignore from 'ignore'
import { DEFAULT_FEATURES } from '../launcher-config.js'
import {
  COMMAND_SURFACE_STATUS,
  getCommandSurfacesByCategory,
} from '../src/commands/surfaceStatus.ts'

const root = process.cwd()
const readme = readFileSync(resolve(root, 'README.md'), 'utf8')
const matrix = readFileSync(resolve(root, 'FEATURES.md'), 'utf8')
const operatingGuide = readFileSync(resolve(root, 'docs', 'operating-guide.md'), 'utf8')
const productGovernance = readFileSync(resolve(root, 'docs', 'product-governance.md'), 'utf8')
const initPrompt = readFileSync(resolve(root, 'src', 'commands', 'init.ts'), 'utf8')
const productPaths = readFileSync(
  resolve(root, 'src', 'utils', 'productPaths.ts'),
  'utf8',
)
const skillChangeDetector = readFileSync(
  resolve(root, 'src', 'utils', 'skills', 'skillChangeDetector.ts'),
  'utf8',
)
const mcpApprovalDialog = readFileSync(
  resolve(root, 'src', 'components', 'MCPServerApprovalDialog.tsx'),
  'utf8',
)
const mcpMultiselectDialog = readFileSync(
  resolve(root, 'src', 'components', 'MCPServerMultiselectDialog.tsx'),
  'utf8',
)

const baselineCommands = getCommandSurfacesByCategory('baseline').map(
  entry => entry.command,
)
const implementedNonBaselineCommands = getCommandSurfacesByCategory(
  'implemented-non-baseline',
).map(entry => entry.command)
const buildExcludedCommands = getCommandSurfacesByCategory('build-excluded').map(
  entry => entry.command,
)
const stubCommands = getCommandSurfacesByCategory('stub').map(
  entry => entry.command,
)

const failures = []

for (const command of baselineCommands) {
  if (!readme.includes(command)) {
    failures.push(`README is missing baseline command ${command}`)
  }
  const escapedCommand = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rowPattern = new RegExp(
    `\\|\\s*\`?${escapedCommand}\`?\\s*\\|\\s*Available\\s*\\|`,
    'i',
  )
  if (!rowPattern.test(matrix)) {
    failures.push(
      `Feature matrix does not mark baseline command ${command} as Available`,
    )
  }
}

for (const command of implementedNonBaselineCommands) {
  const escapedCommand = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rowPattern = new RegExp(
    `\\|\\s*\`?${escapedCommand}\`?\\s*\\|\\s*Available\\s*\\|`,
    'i',
  )
  if (!rowPattern.test(matrix)) {
    failures.push(
      `Feature matrix does not mark implemented non-baseline command ${command} as Available`,
    )
  }
}

for (const command of buildExcludedCommands) {
  if (!matrix.includes(command)) {
    failures.push(`Feature matrix is missing build-excluded command ${command}`)
  }
}

for (const command of stubCommands) {
  if (!matrix.includes(command)) {
    failures.push(`Feature matrix is missing stub command ${command}`)
  }
}

for (const entry of COMMAND_SURFACE_STATUS) {
  if (!entry.reason || !entry.upgradeCondition) {
    failures.push(
      `Surface status entry ${entry.command} is missing reason/upgradeCondition`,
    )
  }
}

if (!/## Slash Commands: Product-Available/.test(matrix)) {
  failures.push(
    'Feature matrix is missing "Slash Commands: Product-Available" section',
  )
}

if (!/## Slash Commands: Implemented but Non-Baseline/.test(matrix)) {
  failures.push(
    'Feature matrix is missing "Slash Commands: Implemented but Non-Baseline" section',
  )
}

if (!/## Slash Commands: Build-Excluded/.test(matrix)) {
  failures.push(
    'Feature matrix is missing "Slash Commands: Build-Excluded" section',
  )
}

if (!/## Slash Commands: Stub/.test(matrix)) {
  failures.push('Feature matrix is missing "Slash Commands: Stub" section')
}

if (/## Slash Commands: Hidden but Implemented/.test(matrix)) {
  failures.push(
    'Feature matrix still uses deprecated section title "Hidden but Implemented"',
  )
}

if (!readme.includes('docs/operating-guide.md')) {
  failures.push('README is missing focused docs link for operating guide')
}

if (!readme.includes('docs/product-governance.md')) {
  failures.push('README is missing focused docs link for product governance')
}

for (const scriptName of [
  'bun run typecheck',
  'bun run check:runtime',
  'bun run smoke:features',
]) {
  if (!readme.includes(scriptName)) {
    failures.push(`README verification section is missing "${scriptName}"`)
  }
}

if (!/Default local maintenance checks:[\s\S]*bun run smoke:engine[\s\S]*bun run scan:pr-intent/.test(readme)) {
  failures.push('README verification section is missing default local maintenance checks')
}

if (
  !/## Runtime Toggles[\s\S]*NOA_CLAUDE_NO_FLICKER=1[\s\S]*NOA_CLAUDE_DISABLE_MOUSE=1[\s\S]*NOA_CLAUDE_DISABLE_MOUSE_CLICKS=1[\s\S]*Legacy `CLAUDE_CODE_\*` names are still accepted for compatibility/.test(
    readme,
  )
) {
  failures.push(
    'README is missing the Noa fullscreen runtime toggles or their compatibility note',
  )
}

if (/Default local maintenance checks:[\s\S]*bun run smoke:engine:live[\s\S]*Release candidate provider check:/.test(readme)) {
  failures.push('README must not list smoke:engine:live as a default local maintenance check')
}

if (!/Release candidate provider check:[\s\S]*bun run smoke:engine:live/.test(readme)) {
  failures.push('README is missing release candidate provider check')
}

if (!/smoke:engine:live[\s\S]*ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN/.test(readme)) {
  failures.push('README must document both supported credentials for smoke:engine:live')
}

if (!/This document merges the runtime, session, worktree, agent, and progress-artifact notes/.test(
  operatingGuide,
)) {
  failures.push('Operating guide is missing merge summary')
}

if (
  !/Runtime behavior switches are driven by environment variables:[\s\S]*NOA_CLAUDE_NO_FLICKER[\s\S]*NOA_CLAUDE_DISABLE_MOUSE[\s\S]*NOA_CLAUDE_DISABLE_MOUSE_CLICKS/.test(
    operatingGuide,
  )
) {
  failures.push(
    'Operating guide is missing the Noa fullscreen runtime toggles',
  )
}

if (/Legacy `CLAUDE_CODE_\*` names remain supported for compatibility/.test(operatingGuide)) {
  failures.push('Operating guide still advertises legacy CLAUDE_CODE_* compatibility')
}

for (const command of baselineCommands) {
  if (!productGovernance.includes(command)) {
    failures.push(`Product governance doc is missing baseline command ${command}`)
  }
}

for (const command of implementedNonBaselineCommands) {
  if (!productGovernance.includes(command)) {
    failures.push(
      `Product governance doc is missing implemented non-baseline command ${command}`,
    )
  }
}

// /output-style and /config → Output style are two doors to one picker,
// writing the same key to the same settings source. If they ever diverge, the
// governance doc has to say which one wins before this line can change.
if (
  !/\/output-style[\s\S]*\/config[\s\S]*interchangeable/i.test(
    productGovernance,
  )
) {
  failures.push(
    'Product governance doc must state that /output-style and /config stay interchangeable entry points',
  )
}

for (const command of buildExcludedCommands) {
  if (!productGovernance.includes(command)) {
    failures.push(`Product governance doc is missing build-excluded command ${command}`)
  }
}

if (
  !/\/remote-control[\s\S]*slash command surface[\s\S]*bridge\/remote runtime code/i.test(
    productGovernance,
  )
) {
  failures.push(
    'Product governance doc must distinguish /remote-control command surface vs runtime bridge code',
  )
}

if (
  !/\/remote-control[\s\S]*slash command surface only[\s\S]*E_BUILD_EXCLUDED_/i.test(
    matrix,
  )
) {
  failures.push(
    'Feature matrix must distinguish /remote-control slash command surface and build-excluded runtime contract',
  )
}

for (const command of stubCommands) {
  if (!productGovernance.includes(command)) {
    failures.push(`Product governance doc is missing stub command ${command}`)
  }
}

if (!/## Runtime Health/.test(operatingGuide)) {
  failures.push('Operating guide is missing runtime health section')
}

if (!/## Session Continuity/.test(operatingGuide)) {
  failures.push('Operating guide is missing session continuity section')
}

if (!/## Worktrees/.test(operatingGuide)) {
  failures.push('Operating guide is missing worktrees section')
}

if (!/## Agents/.test(operatingGuide)) {
  failures.push('Operating guide is missing agents section')
}

for (const [label, text] of [
  ['init prompt', initPrompt],
  ['product paths', productPaths],
  ['skill change detector', skillChangeDetector],
  ['MCP approval dialog', mcpApprovalDialog],
  ['MCP multiselect dialog', mcpMultiselectDialog],
]) {
  if (/legacy .*\.mcp\.json fallback/i.test(text)) {
    failures.push(`${label} still mentions legacy .mcp.json fallback`)
  }
  if (/legacy \\.claude\/skills/i.test(text)) {
    failures.push(`${label} still mentions legacy .claude/skills`)
  }
  if (/legacy \\.claude\/commands/i.test(text)) {
    failures.push(`${label} still mentions legacy .claude/commands`)
  }
}

// Every repo path quoted in agent-facing Markdown must exist. The changelog is
// excluded: it records paths as they were at the time of each release.
let markdownFiles = []
try {
  markdownFiles = execFileSync('git', ['ls-files', '--', '*.md'], { encoding: 'utf8', cwd: root })
    .split('\n')
    .filter(file => file && !file.startsWith('.') && file !== 'docs/release-notes.md')
} catch {
  console.error('Skipping the doc path check: git ls-files is unavailable')
}
for (const file of markdownFiles) {
  const text = readFileSync(resolve(root, file), 'utf8')
  for (const match of text.matchAll(/`((?:src|scripts|gui|services|docs|bin)\/[^`\s*<]+)`/g)) {
    const relPath = match[1]
    if (!existsSync(resolve(root, relPath))) {
      failures.push(`${file} references missing path ${relPath}`)
    }
  }
}

// Build profiles (DEFAULT_FEATURES in launcher-config.js, build.ts's dev-full list) and FEATURES.md must agree about which flags are unlocked.
const buildSource = readFileSync(resolve(root, 'build.ts'), 'utf8')
const buildFlags = new Set()
for (const flag of DEFAULT_FEATURES) buildFlags.add(flag)
const fullBlock = buildSource.match(/(?:const|let)\s+fullExperimentalFeatures\b[^=]*=\s*\[([^\]]*)\]/s)?.[1]
if (fullBlock === undefined) {
  failures.push('build.ts: could not parse the fullExperimentalFeatures array')
} else {
  for (const flag of fullBlock.matchAll(/'([A-Z0-9_]+)'/g)) buildFlags.add(flag[1])
}
const unlockedFlags = new Set()
let inUnlockedSection = false
for (const line of matrix.split('\n')) {
  if (line.startsWith('## ')) inUnlockedSection = line.startsWith('## Unlocked')
  const entry = line.match(/^- `([A-Z][A-Z0-9_]+)`/)
  if (inUnlockedSection && entry) unlockedFlags.add(entry[1])
}
for (const flag of buildFlags) {
  if (!unlockedFlags.has(flag)) {
    failures.push(`FEATURES.md does not list build flag ${flag} under an "Unlocked" section`)
  }
}
for (const flag of unlockedFlags) {
  if (!buildFlags.has(flag)) {
    failures.push(`FEATURES.md lists ${flag} as unlocked, but no build profile enables it`)
  }
}

// The released version is stated in three places; they drift silently otherwise.
const packageVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version
const installScript = readFileSync(resolve(root, 'install.sh'), 'utf8')
const fallbackRef = installScript.match(/FALLBACK_REF="([^"]+)"/)?.[1]
if (fallbackRef !== `v${packageVersion}`) {
  failures.push(`install.sh FALLBACK_REF ${fallbackRef} does not match package.json ${packageVersion}`)
}
const readmeTag = readme.match(/Noa-Claude\/v(\d+\.\d+\.\d+)\/install\.sh/)?.[1]
if (readmeTag !== packageVersion) {
  failures.push(`README release tag v${readmeTag} does not match package.json ${packageVersion}`)
}

// docs/release-notes.md is a build input parsed by src/utils/releaseNotes.ts: every `## `
// section needs at least one `- ` bullet, and a bullet must not be glued onto the previous line.
const releaseNotes = readFileSync(resolve(root, 'docs', 'release-notes.md'), 'utf8')
const sections = releaseNotes.split(/^## /m).slice(1)
for (const section of sections) {
  const version = section.split('\n')[0].trim()
  if (!/^\s*- /m.test(section)) failures.push(`Release notes section ${version} has no bullet, so the parser drops it`)
}
for (const [index, line] of releaseNotes.split('\n').entries()) {
  if (/^- .*\. ?- [A-Z]/.test(line)) failures.push(`docs/release-notes.md:${index + 1}: two bullets are concatenated on one line`)
}

// A path-scoped rule that matches no tracked file never loads, so it is dead text.
let trackedFiles = null
try {
  trackedFiles = execFileSync('git', ['ls-files'], { encoding: 'utf8', cwd: root })
    .split('\n')
    .filter(Boolean)
} catch {
  console.error('Skipping the path-scoped rule check: git ls-files is unavailable')
}
const rulesDirectory = resolve(root, '.claude', 'rules')
const rulePaths = rule => {
  const frontmatter = rule.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
  const paths = []
  let inPaths = false
  for (const line of frontmatter.split('\n')) {
    if (/^paths:\s*$/.test(line)) { inPaths = true; continue }
    if (!inPaths) continue
    const entry = line.match(/^\s*-\s*(.+)$/)
    if (entry) paths.push(entry[1].trim().replace(/^["']|["']$/g, ''))
    else if (line.trim()) inPaths = false
  }
  return paths
}
for (const name of trackedFiles && existsSync(rulesDirectory) ? readdirSync(rulesDirectory) : []) {
  if (!name.endsWith('.md')) continue
  const paths = rulePaths(readFileSync(resolve(rulesDirectory, name), 'utf8'))
  if (!paths.length) {
    // No `paths` frontmatter means the rule loads in every session, so it is never dead.
    continue
  }
  // The loader decides with the `ignore` package (src/utils/claudemd.ts), so match with it too.
  const groups = paths.some(path => path.startsWith('!')) ? [paths] : paths.map(path => [path])
  for (const group of groups) {
    const matcher = ignore().add(group)
    if (!trackedFiles.some(file => matcher.ignores(file))) {
      failures.push(`Rule ${name} matches no tracked file: ${group.join(', ')}`)
    }
  }
}

if (failures.length > 0) {
  console.error('Documentation consistency check failed:')
  for (const failure of failures) {
    console.error(`- ${failure}`)
  }
  process.exit(1)
}

console.log('Documentation consistency check passed.')
