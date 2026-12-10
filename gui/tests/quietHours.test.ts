import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  isInQuietHours,
  nextQuietHoursEnd,
  parseClockMinutes,
  personalQuietHours,
  setPersonalQuietHours,
} from "../server/personal"

const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
let tempDir: string | undefined

afterEach(() => {
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

function atLocal(hour: number, minute: number, day = 10): Date {
  return new Date(2026, 11, day, hour, minute, 0, 0)
}

describe("quiet hours", () => {
  test("parses strict 24-hour HH:MM values", () => {
    expect(parseClockMinutes("00:00")).toBe(0)
    expect(parseClockMinutes("22:30")).toBe(22 * 60 + 30)
    expect(parseClockMinutes("23:59")).toBe(1439)
    expect(parseClockMinutes("24:00")).toBeUndefined()
    expect(parseClockMinutes("12:60")).toBeUndefined()
    expect(parseClockMinutes("noon")).toBeUndefined()
  })

  test("evaluates overnight windows cleanly", () => {
    const cfg = { enabled: true, start: "22:00", end: "08:00" }
    expect(isInQuietHours(cfg, atLocal(21, 59))).toBe(false)
    expect(isInQuietHours(cfg, atLocal(22, 0))).toBe(true)
    expect(isInQuietHours(cfg, atLocal(2, 15))).toBe(true)
    expect(isInQuietHours(cfg, atLocal(7, 59))).toBe(true)
    expect(isInQuietHours(cfg, atLocal(8, 0))).toBe(false)
    expect(isInQuietHours({ ...cfg, enabled: false }, atLocal(2, 15))).toBe(false)
  })

  test("evaluates same-day windows cleanly", () => {
    const cfg = { enabled: true, start: "13:00", end: "15:30" }
    expect(isInQuietHours(cfg, atLocal(12, 59))).toBe(false)
    expect(isInQuietHours(cfg, atLocal(13, 0))).toBe(true)
    expect(isInQuietHours(cfg, atLocal(15, 29))).toBe(true)
    expect(isInQuietHours(cfg, atLocal(15, 30))).toBe(false)
  })

  test("computes nextQuietHoursEnd across midnight", () => {
    const cfg = { enabled: true, start: "22:00", end: "08:00" }
    expect(nextQuietHoursEnd(cfg, atLocal(23, 0, 10))).toBe(atLocal(8, 0, 11).getTime())
    expect(nextQuietHoursEnd(cfg, atLocal(3, 30, 11))).toBe(atLocal(8, 0, 11).getTime())
    expect(nextQuietHoursEnd(cfg, atLocal(10, 0, 11))).toBeUndefined()
  })

  test("validates 1-21 hour duration and persists state", () => {
    tempDir = mkdtempSync(join(tmpdir(), "noa-quiet-hours-"))
    process.env.CLAUDE_CONFIG_DIR = tempDir

    expect(setPersonalQuietHours({ enabled: true, start: "22:00", end: "22:30" }).status).toBe(400)
    expect(setPersonalQuietHours({ enabled: true, start: "22:00", end: "20:00" }).status).toBe(400)

    const saved = setPersonalQuietHours({ enabled: true, start: "23:00", end: "07:30" })
    expect(saved.status).toBe(200)
    expect(personalQuietHours()).toEqual({ enabled: true, start: "23:00", end: "07:30" })
  })
})
