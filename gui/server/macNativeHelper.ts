// Resolves, lazily compiles (in dev), and invokes the native macOS EventKit/Contacts helper.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import { configHome } from "./sessions"

const HELPER_TIMEOUT_MS = 30_000
const COMPILE_TIMEOUT_MS = 60_000

let compileInFlight: Promise<string> | null = null

export function macHelperSourcePath(): string {
  return resolve(import.meta.dir, "native", "noa-mac-helper.swift")
}

export function resolvePackagedMacHelperPath(): string | undefined {
  const candidates = [
    process.env.NOA_MAC_HELPER_PATH,
    // Packaged app layout: Contents/Resources/repo/gui/server/main.js -> Contents/Resources/mac-helper/noa-mac-helper
    resolve(import.meta.dir, "../../../mac-helper/noa-mac-helper"),
  ]
  return candidates.find((p): p is string => Boolean(p && existsSync(p)))
}

async function compileDevHelper(sourcePath: string): Promise<string> {
  const source = readFileSync(sourcePath)
  const target = `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx13.0`
  const hash = createHash("sha256").update(target).update("\0").update(source).digest("hex").slice(0, 12)
  const cacheDir = join(configHome(), "cache", "mac-helper")
  const binPath = join(cacheDir, `noa-mac-helper-${hash}`)
  if (existsSync(binPath)) return binPath

  mkdirSync(cacheDir, { recursive: true })
  const tmpPath = `${binPath}.${process.pid}.${Date.now()}.tmp`
  const proc = Bun.spawn(
    ["swiftc", "-O", "-target", target, "-framework", "EventKit", "-framework", "Contacts", sourcePath, "-o", tmpPath],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  )
  let timedOut = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    timedOut = true
    try { proc.kill() } catch { /* Already exited. */ }
    killTimer = setTimeout(() => { try { proc.kill("SIGKILL") } catch { /* Already exited. */ } }, 2_000)
    killTimer.unref?.()
  }, COMPILE_TIMEOUT_MS)

  try {
    const [, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (timedOut) {
      throw new Error("Compiling macOS native helper timed out.")
    }
    if (code !== 0) {
      throw new Error(`Failed to compile macOS native helper: ${stderr.trim() || `swiftc exited with code ${code}`}`)
    }
    renameSync(tmpPath, binPath)
    return binPath
  } catch (error) {
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath) } catch { /* Ignore cleanup failure. */ }
    throw error
  } finally {
    clearTimeout(timer)
    if (killTimer) clearTimeout(killTimer)
  }
}

export async function ensureMacHelperBinary(): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("Apple app connectors are only available on macOS.")
  }
  const packaged = resolvePackagedMacHelperPath()
  if (packaged) return packaged

  const sourcePath = macHelperSourcePath()
  if (!existsSync(sourcePath)) {
    throw new Error(`macOS native helper binary not found (and source missing at ${sourcePath}).`)
  }
  if (!compileInFlight) {
    compileInFlight = compileDevHelper(sourcePath).finally(() => {
      compileInFlight = null
    })
  }
  return compileInFlight
}

export type MacHelperCommand =
  | "calendar-list"
  | "calendar-create"
  | "calendar-update"
  | "calendar-delete"
  | "reminders-list"
  | "reminders-create"
  | "reminders-complete"
  | "reminders-update"
  | "contacts-search"

export async function runMacHelper<T = Record<string, unknown>>(
  command: MacHelperCommand,
  payload: Record<string, unknown>,
  binaryPath?: string,
): Promise<T> {
  if (process.platform !== "darwin") {
    throw new Error("Apple app connectors are only available on macOS.")
  }
  const bin = binaryPath ?? await ensureMacHelperBinary()
  // Pass JSON via argv with stdin: "ignore" to avoid Bun 1.3.9's stdin Response GC UAF during concurrent spawns.
  const proc = Bun.spawn([bin, command, JSON.stringify(payload)], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  let timedOut = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    timedOut = true
    try { proc.kill() } catch { /* Already exited. */ }
    killTimer = setTimeout(() => { try { proc.kill("SIGKILL") } catch { /* Already exited. */ } }, 2_000)
    killTimer.unref?.()
  }, HELPER_TIMEOUT_MS)

  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (timedOut) {
      throw new Error("macOS native helper timed out. If a permission prompt appeared, allow access in System Settings → Privacy & Security for Noa Agent, then retry.")
    }
    let parsed: { ok?: boolean; data?: T; error?: string } | undefined
    const trimmed = stdout.trim()
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed) as { ok?: boolean; data?: T; error?: string }
      } catch { /* Fall through to raw error below. */ }
    }
    if (parsed?.ok === true) {
      return parsed.data as T
    }
    const errMsg = parsed?.error || stderr.trim() || `noa-mac-helper exited with code ${code}`
    throw new Error(errMsg)
  } finally {
    clearTimeout(timer)
    if (killTimer) clearTimeout(killTimer)
  }
}
