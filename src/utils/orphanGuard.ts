import { type ChildProcess, spawn } from 'child_process'
import { logForDebugging } from './debug.js'

// Reads "+ <pid>" and "- <pid>" lines. The pipe closes when this process ends,
// however it ends; whatever is still listed then has lost its owner.
const GUARD_SCRIPT = `trap '' HUP INT TERM
pids=
while read -r op pid; do
  if [ "$op" = + ]; then pids="$pids $pid"; continue; fi
  rest=
  for p in $pids; do [ "$p" = "$pid" ] || rest="$rest $p"; done
  pids=$rest
done
for p in $pids; do kill -s KILL -- "-$p"; done 2>/dev/null`

let guard: ChildProcess | undefined

function getGuard(): ChildProcess {
  if (guard) return guard
  // Its own session, so a signal to our group does not take it down with us.
  const child = spawn('/bin/sh', ['-c', GUARD_SCRIPT], {
    cwd: '/',
    detached: true,
    env: {},
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  const drop = (reason: unknown) => {
    logForDebugging(`Shell orphan guard stopped: ${reason}`)
    if (guard === child) guard = undefined
  }
  child.on('error', drop)
  child.on('exit', drop)
  child.stdin?.on('error', drop)
  child.unref()
  ;(child.stdin as unknown as { unref?: () => void } | null)?.unref?.()
  guard = child
  return child
}

/**
 * Kill a command's process group if this process dies without cleaning up
 * (SIGKILL, crash). The command must lead its own group. It is released when
 * it exits, so anything it left running on purpose is not touched.
 */
export function killWithParent(command: ChildProcess): void {
  if (process.platform === 'win32' || !command.pid) return
  const { pid } = command
  getGuard().stdin?.write(`+ ${pid}\n`)
  command.once('exit', () => guard?.stdin?.write(`- ${pid}\n`))
}
