import { expect, test } from "bun:test"
import { migrateAppearance } from "../src/lib/appearanceMigration"

test("retiring font smoothing removes the opt-out without resetting other font preferences", () => {
  const saved = { fontSmoothing: false, uiFontSize: 15, codeFontSize: 16 }
  const migrated = migrateAppearance(saved)
  expect("fontSmoothing" in migrated).toBe(false)
  expect(migrated.uiFontSize).toBe(15)
  expect(migrated.codeFontSize).toBe(16)
  expect(saved.fontSmoothing).toBe(false)
})

// Saved preferences from before the motion setting became a three-way choice must keep their meaning.
test("stored reduceMotion carries over to motion", () => {
  expect(migrateAppearance({ reduceMotion: true }).motion).toBe("reduced")
  expect(migrateAppearance({ reduceMotion: false }).motion).toBe("system")
  expect("reduceMotion" in migrateAppearance({ reduceMotion: true })).toBe(false)
})

test("an explicit motion value wins over the legacy boolean", () => {
  expect(migrateAppearance({ reduceMotion: true, motion: "system" }).motion).toBe("system")
})


test("migrates legacy reading widths without changing the selected tier", () => {
  for (const [from, to] of [[680, 768], [800, 960], [880, 960], [1040, 1280], [768, 768], [960, 960], [1280, 1280]]) {
    expect(migrateAppearance({ maxWidth: from }).maxWidth).toBe(to)
  }
})
