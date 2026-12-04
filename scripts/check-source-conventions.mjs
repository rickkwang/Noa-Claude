#!/usr/bin/env bun
// Conventions that agent instructions used to carry in prose:
//  1. `Text` from src/ink.ts resolves theme keys only, so a raw background color is dropped
//     silently — pass raw colors to `BaseText` (or add a theme key).
//  2. scripts/bun-test-preload.ts is the only test preload, in every bunfig.toml.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = process.cwd()
const failures = []
const PRELOAD = resolve(root, 'scripts/bun-test-preload.ts')

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.') || name === 'dist') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) yield* walk(full)
    else yield full
  }
}

const RAW_COLOR_VALUE = /^(?:#[0-9a-fA-F]{3,8}|rgb\(|ansi)/
const RAW_COLOR_EXPR = /['"`](#[0-9a-fA-F]{3,8}|rgb\(|ansi)/
const RAW_COLOR_CONST = /(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*['"`](?:#[0-9a-fA-F]{3,8}|rgb\(|ansi)/g

for (const file of walk(resolve(root, 'src'))) {
  if (!/\.tsx?$/.test(file)) continue
  const source = readFileSync(file, 'utf8')
  // Local names bound to ThemedText: `Text` from ink.ts (including `Text as T`) or default import from ThemedText.
  const themedTextNames = new Set([
    ...[...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*ink(\.js)?['"]/g)]
      .flatMap(match => match[1].split(','))
      .map(specifier => specifier.trim().match(/^Text(?:\s+as\s+(\w+))?$/)?.[1] ?? (specifier.trim() === 'Text' ? 'Text' : null))
      .filter(Boolean),
    ...[...source.matchAll(/import\s+(\w+)\s+from\s*['"][^'"]*ThemedText(\.js)?['"]/g)]
      .map(match => match[1]),
  ])
  if (!themedTextNames.size) continue

  const rawConstants = new Set([...source.matchAll(RAW_COLOR_CONST)].map(match => match[1]))
  for (const name of themedTextNames) {
    const pattern = new RegExp(`<${name}\\b[^>]*?backgroundColor\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{([^}]+)\\})`, 'g')
    for (const match of source.matchAll(pattern)) {
      const literal = match[1] ?? match[2]
      const expr = match[3]
      const isRaw = literal !== undefined
        ? RAW_COLOR_VALUE.test(literal.trim())
        : RAW_COLOR_EXPR.test(expr) || rawConstants.has(expr.trim())
      if (isRaw) {
        failures.push(`${file.slice(root.length + 1)}: raw background color on ThemedText is dropped — use BaseText or a theme key`)
        break
      }
    }
  }
}

for (const file of walk(root)) {
  if (file.slice(root.length + 1) !== 'bunfig.toml' && !file.endsWith('/bunfig.toml')) continue
  const parsed = Bun.TOML.parse(readFileSync(file, 'utf8'))
  const preloads = [parsed.preload, parsed.test?.preload].flat().filter(Boolean)
  for (const preload of preloads) {
    if (resolve(dirname(file), preload) !== PRELOAD) {
      failures.push(`${file.slice(root.length + 1)}: the only test preload is scripts/bun-test-preload.ts (found ${preload})`)
    }
  }
}

for (const failure of failures) console.error(failure)
assert.equal(failures.length, 0, 'Source convention checks failed')
console.log('Source convention checks passed.')
