import { describe, expect, test } from "bun:test"
import { parseBlocks, parseStreaming } from "../src/components/markdownGrammar"
import { highlightLanguageForPath, codeLanguageName, resolveHighlightLanguage } from "../src/lib/codeLanguages"
import { readJsonStorage, readStorage, removeStorage, writeStorage } from "../src/lib/storage"

describe("gui/src hardening regressions", () => {
  test("parseStreaming matches parseBlocks for multiline and escaped reference definitions", () => {
    const examples = [
      "[foo\nbar]\n\nSecond paragraph.\n\nThird paragraph.\n\n[foo\nbar]: https://example.com\n",
      "[a\\]b]\n\nSecond paragraph.\n\nThird paragraph.\n\n[a\\]b]: https://example.com\n",
    ]
    for (const text of examples) {
      const cache = { text: "", tokens: [] as ReturnType<typeof parseBlocks>[number][] }
      for (let len = 1; len <= text.length; len += 3) {
        const prefix = text.slice(0, len)
        expect(JSON.stringify(parseStreaming(prefix, cache))).toBe(JSON.stringify(parseBlocks(prefix)))
      }
    }
  })

  test("highlightLanguageForPath handles basenames, Makefiles, and extensionless files", () => {
    expect(highlightLanguageForPath("Makefile")).toBe("makefile")
    expect(highlightLanguageForPath("src/Makefile")).toBe("makefile")
    expect(highlightLanguageForPath("src/app.tsx")).toBe("typescript")
    expect(highlightLanguageForPath("go")).toBeUndefined()
    expect(highlightLanguageForPath("src/sh")).toBeUndefined()
    expect(highlightLanguageForPath(".env")).toBeUndefined()
    expect(resolveHighlightLanguage("tsx")).toBe("typescript")
    expect(codeLanguageName("py")).toBe("Python")
  })

  test("storage helpers safely catch SecurityError and QuotaExceededError", () => {
    const brokenStorage = {
      getItem() { throw new DOMException("Denied", "SecurityError") },
      setItem() { throw new DOMException("Quota", "QuotaExceededError") },
      removeItem() { throw new DOMException("Denied", "SecurityError") },
    } as unknown as Storage

    expect(readStorage("k", brokenStorage)).toBeNull()
    expect(writeStorage("k", "v", brokenStorage)).toBe(false)
    expect(() => removeStorage("k", brokenStorage)).not.toThrow()
    expect(readJsonStorage("k", { ok: true }, brokenStorage)).toEqual({ ok: true })
  })
})
