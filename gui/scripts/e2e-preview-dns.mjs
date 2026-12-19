import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const filename = fileURLToPath(new URL('../electron/preview.cjs', import.meta.url))
const source = `${readFileSync(filename, 'utf8')}\nmodule.exports.__resolvesToPrivate = resolvesToPrivate\n`
let lookup = async () => []
const electron = { ipcMain: { handle() {} } }
const require = createRequire(import.meta.url)
const loaded = { exports: {} }
new Function('require', 'module', 'exports', '__filename', '__dirname', source)(
  (id) => id === 'electron' ? electron : id === 'dns' ? { promises: { lookup: (...args) => lookup(...args) } } : require(id),
  loaded,
  loaded.exports,
  filename,
  dirname(filename),
)
const { registerPreview, __resolvesToPrivate: resolvesToPrivate } = loaded.exports
const artifacts = mkdtempSync(join(tmpdir(), 'noa-preview-dns-e2e-'))
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8' }).trim()
const observed = []
let exitCode = 0
try {
  lookup = async () => { throw new Error('temporary DNS failure') }
  observed.push({ case: 'lookup-error', private: await resolvesToPrivate('https://failure.example') })
  const preview = registerPreview({ ipcMain: electron.ipcMain, blockedOrigins: () => [], getWindow: () => ({ isDestroyed: () => false }), logins: () => ({}) })
  await assert.rejects(
    preview.execute('browser.open', { cwd: '/tmp', tabId: 'failure', url: 'https://failure.example' }),
    /only allows public/,
  )
  observed.push({ case: 'browser-open-lookup-error', blocked: true })

  lookup = async () => []
  observed.push({ case: 'empty-result', private: await resolvesToPrivate('https://empty.example') })
  lookup = async () => [{ address: '93.184.216.34', family: 4 }]
  observed.push({ case: 'public', private: await resolvesToPrivate('https://public.example') })
  lookup = async () => [{ address: '127.0.0.1', family: 4 }]
  observed.push({ case: 'private', private: await resolvesToPrivate('https://private.example') })

  let attempt = 0
  lookup = async () => {
    attempt++
    if (attempt === 1) throw new Error('temporary DNS failure')
    return [{ address: '93.184.216.34', family: 4 }]
  }
  const first = await resolvesToPrivate('https://retry.example')
  const second = await resolvesToPrivate('https://retry.example')
  observed.push({ case: 'retry', first, second, attempts: attempt })
  assert.equal(first, true)
  assert.equal(second, false)
  assert.equal(attempt, 2)
  for (const row of observed) {
    if (row.case === 'lookup-error' || row.case === 'empty-result' || row.case === 'private') assert.equal(row.private, true)
    if (row.case === 'public') assert.equal(row.private, false)
  }
} catch (error) {
  exitCode = 1
  console.error(error)
} finally {
  mkdirSync(artifacts, { recursive: true })
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({
    command: 'bun run gui/scripts/e2e-preview-dns.mjs',
    revision,
    dirtyTree: true,
    inputs: ['lookup error', 'empty DNS result', 'public address', 'loopback address', 'failed lookup followed by public retry'],
    observed,
    exit_code: exitCode,
  }, null, 2))
}
console.log(exitCode === 0 ? `PASS preview DNS checks fail closed; see ${artifacts}` : `FAIL see ${artifacts}`)
process.exit(exitCode)
