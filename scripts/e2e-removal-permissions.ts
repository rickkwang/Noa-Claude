// Exercise Bash's real permission pipeline without executing removal commands.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const artifacts = process.argv.includes('--artifacts') ? resolve(process.argv[process.argv.indexOf('--artifacts') + 1]!) : mkdtempSync(join(tmpdir(), 'noa-removal-e2e-'))
mkdirSync(artifacts, { recursive: true })
const project = join(artifacts, 'project')
mkdirSync(project, { recursive: true })
process.chdir(project)
for (const name of Object.keys(process.env)) if (/^(NOA_|CLAUDE_|ANTHROPIC_|OPENAI_)/.test(name)) delete process.env[name]
process.env.CLAUDE_CONFIG_DIR = join(artifacts, 'config')
;(globalThis as any).MACRO = { VERSION: '1.17.0' }
const { getEmptyToolPermissionContext } = await import('../src/Tool.js')
const { hasPermissionsToUseTool } = await import('../src/utils/permissions/permissions.js')
const { BashTool } = await import('../src/tools/BashTool/BashTool.js')
const { createAssistantMessage } = await import('../src/utils/messages.js')
const { SandboxManager } = await import('../src/utils/sandbox/sandbox-adapter.js')
const { resetSettingsCache } = await import('../src/utils/settings/settingsCache.js')
mkdirSync(process.env.CLAUDE_CONFIG_DIR!, { recursive: true })
const dangerous = [
  '/usr/bin/sudo -iu root rm -rf /', '/usr/bin/env -S "rm -rf /"',
  'sudo -iu root rm -rf "$HOME"', 'sudo -Hu root rm -rf "$HOME"',
  'sudo -uroot rm -rf /', 'sudo --user=root rm -rf /', 'sudo -u root -- rm -rf /',
  'env -S "rm -rf /"', 'env --split-string="rm -rf /"', 'env -Srm -rf /', 'env -iS "rm -rf /"',
  'find "$HOME" -name "*" -delete', 'find / -iname "*" -a -delete',
  'env -S "rm\\_-rf\\_/"', 'env -S "rm -rf" "$HOME"',
  'find / -name "**" -delete', 'find / -name "fixture-specific-file" -o -delete',
  'find / -name "*" -a -delete -o -false', 'find / ! -false -delete',
  'find -delete', 'find -L -delete', 'find "$(pwd)" -delete',
  'rm -rf /Volumes/External', 'rm -r /Volumes/External/Project', 'rm -R /media/user/USB',
  'rm -rf /mnt/c', 'rm --recursive /run/media/user/USB/',
  // Writes to protected home files, however the path is spelled.
  'echo x >> ~/.zshrc', 'echo x > ~/.bashrc', 'echo x >> "$HOME/.profile"', 'echo x >| ${HOME}/.zprofile',
  'echo x &> ~/.gitconfig', 'echo x | tee -a ~/.zshrc', 'cp a ~/.zshrc | cat',
  'echo x >> "$HOME"/.zshrc', 'echo x >> ~/".zshrc"', 'echo x >> ~/.zsh\\rc', 'cp a "$HOME/.zshrc"', 'cp a "$HOME"/.zshrc',
  'echo x | tee -a $HOME/.zshrc', 'echo x | tee -a "${HOME}/.zshrc"',
  'echo x >> ~/.zshenv', 'echo x > "$HOME/.zlogin"', 'echo x >> ~/.ssh/authorized_keys', 'cp a $HOME/.ssh/config',
  'somecmd | cat >> ~/.zshrc', 'somecmd | cat >> .git/config', `echo x >| ${process.env.HOME}/.zshrc`, 'cat <<EOF >> ~/.zshrc\nx\nEOF',
]
const benign = [
  'sudo -iu root rm -rf build', 'sudo -uroot rm -rf build',
  'env -S "rm -rf build"', 'env --split-string="rm -rf build"',
  'env -S "rm -rf" "\\$HOME"', 'env -S "rm -rf" "build/has\'quote"',
  'find build -name "*.o" -o -delete',
  'find . -name "*.o" -delete', 'find / -name "fixture-specific-file" -delete',
  'find build -name "*" -delete', 'find build -delete', 'rm -rf build',
  'rm -rf /Volumes/External/Project/build', 'rm /mnt/c/notes.txt',
  'echo x >> ~/notes.txt', 'echo x > "$HOME/notes.txt"', 'echo x | tee ~/notes.txt', 'cat ~/.zshrc | head', 'sort < ~/.zshrc',
  'echo x >> ~/.ssh/known_hosts', 'echo x > config', 'cat ~/.ssh/config | head',
  '# see > ~/.zshrc\nls $(pwd)', "cp a '$HOME/.zshrc.d'", 'cp a "$HOME/notes.txt"', 'echo "it\'s $HOME" > out',
  'git commit -m "run: echo x >> ~/.zshrc"', 'echo "run: echo x >> ~/.zshrc"', "cat <<'EOF' > README.md\necho x >> ~/.zshrc\nEOF",
]
const observed: unknown[] = []
let passed = false
try {
  for (const mode of ['default', 'bypassPermissions']) {
    const toolPermissionContext = { ...getEmptyToolPermissionContext(), mode, alwaysAllowRules: { localSettings: ['Bash(*)'] } }
    const context: any = { getAppState: () => ({ toolPermissionContext }), abortController: new AbortController(), options: { isNonInteractiveSession: false, tools: [BashTool] }, messages: [] }
    for (const command of [...dangerous, ...benign]) {
      const result = await hasPermissionsToUseTool(BashTool, { command }, context, createAssistantMessage({ content: 'Permission fixture' }), 'fixture')
      observed.push({ mode, command, result })
      writeFileSync(join(artifacts, 'results.json'), JSON.stringify(observed, null, 2))
      if (dangerous.includes(command)) {
        assert.equal(result.behavior, 'ask', `${mode}: ${command}`)
        assert.equal(result.decisionReason?.type, 'safetyCheck', `${mode}: ${command}`)
      } else {
        assert.notEqual(result.decisionReason?.type, 'safetyCheck', `${mode}: ordinary cleanup was blocked`)
        if (mode === 'bypassPermissions') assert.equal(result.behavior, 'allow', command)
      }
    }
  }
  // Sandbox auto-allow skips the prompt for ordinary commands, but the workspace stays writable inside the sandbox.
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }))
  resetSettingsCache()
  assert.ok(SandboxManager.isSandboxingEnabled(), 'this check needs a platform with sandbox support')
  const sandboxed: any = { getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }), abortController: new AbortController(), options: { isNonInteractiveSession: false, tools: [BashTool] }, messages: [] }
  for (const [command, behavior] of [['rm -rf .', 'ask'], ['rm -rf "."', 'ask'], ["rm -rf '..'", 'ask'], [`rm -rf "${process.cwd()}"`, 'ask'], [`cd .. && rm -rf ${basename(process.cwd())}`, 'ask'], ['cd src && rm -rf build', 'allow'], ['echo hi && rm -rf ..', 'ask'], ['rm -rf ~', 'ask'], ['rm -rf build', 'allow'], ['echo "rm -rf ."', 'allow']] as const) {
    const result = await hasPermissionsToUseTool(BashTool, { command }, sandboxed, createAssistantMessage({ content: 'Permission fixture' }), 'fixture')
    observed.push({ mode: 'sandbox', command, result })
    assert.equal(result.behavior, behavior, `sandbox: ${command}`)
    if (behavior === 'ask') assert.equal(result.decisionReason?.type, 'safetyCheck', `sandbox: ${command}`)
  }
  writeFileSync(join(artifacts, 'results.json'), JSON.stringify(observed, null, 2))
  for (const autoAllowBashIfSandboxed of [undefined, false]) {
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed } }))
    resetSettingsCache()
    assert.ok(SandboxManager.isSandboxingEnabled())
    const command = 'rm -rf build'
    const result = await hasPermissionsToUseTool(BashTool, { command }, sandboxed, createAssistantMessage({ content: 'Permission fixture' }), 'fixture')
    observed.push({ mode: 'sandbox', autoAllowBashIfSandboxed: autoAllowBashIfSandboxed ?? 'unset', command, result })
    writeFileSync(join(artifacts, 'results.json'), JSON.stringify(observed, null, 2))
    assert.equal(result.behavior, 'ask', `sandbox auto-allow: ${autoAllowBashIfSandboxed}`)
  }
  passed = true
  console.log(`PASS ${observed.length} permission decisions; no shell command executed`)
} finally {
  let revision = 'unavailable'; try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(import.meta.dir, '..'), encoding: 'utf8' }).trim() } catch {}
  const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({ command: process.argv, revision, inputs: { dangerous, benign }, source_sha256: sha(resolve(import.meta.dir, '../src/tools/BashTool/pathValidation.ts')), transport: 'Real Bash permission pipeline including bypass-mode precedence; tool execution never invoked', observed: observed.length, exit_code: passed ? 0 : 1 }, null, 2))
}
