// Exercise bypass state boundaries without executing the requested Write.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const artifacts = process.argv.includes('--artifacts') ? resolve(process.argv[process.argv.indexOf('--artifacts') + 1]!) : mkdtempSync(join(tmpdir(), 'noa-bypass-state-e2e-'))
mkdirSync(artifacts, { recursive: true })
// Project-scoped settings (.noa/settings.local.json) resolve from the cwd.
process.chdir(artifacts)
for (const name of Object.keys(process.env)) if (/^(NOA_|CLAUDE_|ANTHROPIC_|OPENAI_|IS_SANDBOX$)/.test(name)) delete process.env[name]
process.env.CLAUDE_CONFIG_DIR = join(artifacts, 'config')
process.env.CLAUDE_CODE_PRODUCT_DIR = process.env.CLAUDE_CONFIG_DIR
process.env.NODE_ENV = 'test'
;(globalThis as any).MACRO = { VERSION: '1.17.0' }

const { getEmptyToolPermissionContext } = await import('../src/Tool.js')
const { FileWriteTool } = await import('../src/tools/FileWriteTool/FileWriteTool.js')
const { FileEditTool } = await import('../src/tools/FileEditTool/FileEditTool.js')
const { NotebookEditTool } = await import('../src/tools/NotebookEditTool/NotebookEditTool.js')
const { createAssistantMessage } = await import('../src/utils/messages.js')
const { applyPermissionUpdate, persistPermissionUpdate } = await import('../src/utils/permissions/PermissionUpdate.js')
const { initialPermissionModeFromCLI, initializeToolPermissionContext } = await import('../src/utils/permissions/permissionSetup.js')
const { hasPermissionsToUseTool } = await import('../src/utils/permissions/permissions.js')
const { resetSettingsCache } = await import('../src/utils/settings/settingsCache.js')
const { getSettingsForSource, hasSkipDangerousModePermissionPrompt } = await import('../src/utils/settings/settings.js')
const { getAllowedSettingSources, setAllowedSettingSources } = await import('../src/bootstrap/state.js')

const observed: unknown[] = []
let passed = false
try {
  const base = getEmptyToolPermissionContext()
  const rejected = applyPermissionUpdate(base, { type: 'setMode', mode: 'bypassPermissions', destination: 'session' })
  assert.equal(rejected.mode, 'default')
  const available = { ...base, isBypassPermissionsModeAvailable: true }
  const accepted = applyPermissionUpdate(available, { type: 'setMode', mode: 'bypassPermissions', destination: 'session' })
  assert.equal(accepted.mode, 'bypassPermissions')
  observed.push({ setModeRejected: rejected.mode, setModeAccepted: accepted.mode })

  const bypassAvailable = async () => (await initializeToolPermissionContext({ allowedToolsCli: [], disallowedToolsCli: [], permissionMode: 'default', allowDangerouslySkipPermissions: false, addDirs: [] })).toolPermissionContext.isBypassPermissionsModeAvailable
  const realGetuid = process.getuid
  let nonRoot: boolean, root: boolean, rootSandboxed: boolean
  try {
    process.getuid = () => 501
    nonRoot = await bypassAvailable()
    process.getuid = () => 0
    root = await bypassAvailable()
    process.env.IS_SANDBOX = '1'
    rootSandboxed = await bypassAvailable()
  } finally {
    process.getuid = realGetuid
    delete process.env.IS_SANDBOX
  }
  assert.deepEqual({ nonRoot, root, rootSandboxed }, { nonRoot: true, root: false, rootSandboxed: true })
  observed.push({ bypassAvailableNonRoot: nonRoot, bypassAvailableRoot: root, bypassAvailableRootSandboxed: rootSandboxed })

  assert.equal(initialPermissionModeFromCLI({ permissionModeCli: undefined, dangerouslySkipPermissions: undefined, inheritedPermissionMode: 'bypassPermissions' }).mode, 'default')
  mkdirSync(join(artifacts, '.noa'), { recursive: true })
  writeFileSync(join(artifacts, '.noa', 'settings.local.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true }))
  resetSettingsCache()
  assert.equal(getSettingsForSource('localSettings')?.skipDangerousModePermissionPrompt, true)
  assert.equal(hasSkipDangerousModePermissionPrompt(), false)
  assert.equal(initialPermissionModeFromCLI({ permissionModeCli: undefined, dangerouslySkipPermissions: undefined, inheritedPermissionMode: 'bypassPermissions' }).mode, 'default')
  observed.push({ localSettingsConsentLoaded: true, localSettingsConsentCounts: false, inheritedWithLocalConsent: 'default' })
  mkdirSync(process.env.CLAUDE_CONFIG_DIR!, { recursive: true })
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true }))
  resetSettingsCache()
  assert.equal(initialPermissionModeFromCLI({ permissionModeCli: undefined, dangerouslySkipPermissions: undefined, inheritedPermissionMode: 'bypassPermissions' }).mode, 'bypassPermissions')
  observed.push({ inheritedWithoutConsent: 'default', inheritedWithConsent: 'bypassPermissions' })
  // --setting-sources without user: consent stored there no longer counts.
  const allowedSources = getAllowedSettingSources()
  setAllowedSettingSources(['projectSettings', 'localSettings'])
  resetSettingsCache()
  try {
    assert.equal(hasSkipDangerousModePermissionPrompt(), false)
    assert.equal(initialPermissionModeFromCLI({ permissionModeCli: undefined, dangerouslySkipPermissions: undefined, inheritedPermissionMode: 'bypassPermissions' }).mode, 'default')
  } finally {
    setAllowedSettingSources(allowedSources)
    resetSettingsCache()
  }
  assert.equal(hasSkipDangerousModePermissionPrompt(), true)
  observed.push({ userConsentWithUserSourceDisabled: false })

  const settingsPath = join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json')
  writeFileSync(settingsPath, '{}')
  resetSettingsCache()
  persistPermissionUpdate({ type: 'setMode', mode: 'bypassPermissions', destination: 'userSettings' })
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).permissions, undefined)
  persistPermissionUpdate({ type: 'setMode', mode: 'acceptEdits', destination: 'userSettings' })
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).permissions.defaultMode, 'acceptEdits')
  observed.push({ bypassPersisted: false, acceptEditsPersisted: true })

  for (const isNonInteractiveSession of [true, false]) {
    const toolPermissionContext = { ...available, mode: 'plan', prePlanMode: 'bypassPermissions' }
    const context: any = {
      abortController: new AbortController(),
      getAppState: () => ({ toolPermissionContext }),
      options: { isNonInteractiveSession, tools: [FileWriteTool] },
      messages: [],
    }
    const result = await hasPermissionsToUseTool(FileWriteTool, { file_path: join(artifacts, 'not-written.txt'), content: 'not written' }, context, createAssistantMessage({ content: 'Permission fixture' }), 'fixture')
    assert.equal(result.behavior, isNonInteractiveSession ? 'ask' : 'allow')
    observed.push({ isNonInteractiveSession, planWrite: result.behavior })
  }
  assert.equal(existsSync(join(artifacts, 'not-written.txt')), false)

  persistPermissionUpdate({
    type: 'setMode',
    mode: 'auto' as never,
    destination: 'projectSettings',
  })
  const projectSettingsAfterAuto = join(artifacts, '.noa', 'settings.json')
  assert.equal(existsSync(projectSettingsAfterAuto), false)

  const sensitivePath = join(artifacts, '.noa', 'settings.json')
  const writeProjection = FileWriteTool.toAutoClassifierInput({ file_path: sensitivePath, content: 'PRIVATE_WRITE_VALUE' })
  const editProjection = FileEditTool.toAutoClassifierInput({ file_path: sensitivePath, old_string: 'old', new_string: 'PRIVATE_EDIT_VALUE', replace_all: false })
  const notebookProjection = NotebookEditTool.toAutoClassifierInput({ notebook_path: sensitivePath, new_source: 'PRIVATE_NOTEBOOK_VALUE' })
  assert.ok(!writeProjection.includes('PRIVATE_WRITE_VALUE'))
  assert.ok(!editProjection.includes('PRIVATE_EDIT_VALUE'))
  assert.ok(!notebookProjection.includes('PRIVATE_NOTEBOOK_VALUE'))
  assert.ok(FileWriteTool.toAutoClassifierInput({ file_path: join(artifacts, 'ordinary.txt'), content: 'ORDINARY_VALUE' }).includes('ORDINARY_VALUE'))
  observed.push({ sensitiveWriteWithheld: true, sensitiveEditWithheld: true, sensitiveNotebookWithheld: true, ordinaryWritePreserved: true })
  passed = true
  console.log('PASS bypass setMode, root availability, consent sources and inheritance, persistence, and plan boundaries; no Write executed')
} finally {
  let revision = 'unavailable'
  try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(import.meta.dir, '..'), encoding: 'utf8' }).trim() } catch {}
  const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
  writeFileSync(join(artifacts, 'results.json'), JSON.stringify(observed, null, 2))
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({
    command: process.argv,
    revision,
    transport: 'Real permission state and decision functions; tool execution never invoked',
    source_sha256: {
      permissionUpdate: sha(resolve(import.meta.dir, '../src/utils/permissions/PermissionUpdate.ts')),
      permissionSetup: sha(resolve(import.meta.dir, '../src/utils/permissions/permissionSetup.ts')),
      permissions: sha(resolve(import.meta.dir, '../src/utils/permissions/permissions.ts')),
    },
    observed: observed.length,
    exit_code: passed ? 0 : 1,
  }, null, 2))
}
console.log(`Evidence: ${artifacts}`)
