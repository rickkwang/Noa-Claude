import { describe, expect, test } from "bun:test"
import type { AppSettings } from "../src/types"
import type { ProviderInfo } from "../src/agent/protocol"
import { composerShortcutRows } from "../src/lib/shortcuts"
import { buildSettingsSearchIndex, filterSettingsSearch } from "../src/components/settings/searchIndex"
import { defaultSettings, isDefaultAppearance } from "../src/theme/settings"
import { DEFAULT_PERSONAL_BUBBLE_PRESET, PERSONAL_BUBBLE_PRESETS, findPersonalBubblePreset, isEmojiOnlyMessage, splitLeadingQuote, splitPersonalParagraphs } from "../src/lib/personalBubbles"
import { shouldRefuseSendFlight } from "../src/components/personalSendMotion"
import { THEME_PRESETS } from "../src/lib/themePalette"
import { getCachedFontFamilies, loadFontFamilies, resetLocalFontsCache } from "../src/lib/localFonts"

const sampleProviders: ProviderInfo[] = [
  { id: "__anthropic__", name: "Anthropic", type: "anthropic", active: true },
  { id: "p-openai", name: "Work OpenAI", type: "openai", active: false, model: "gpt-4o", hasKey: true },
]

describe("settings search index", () => {
  test("includes previously missing settings across General, Appearance, and Providers", () => {
    const index = buildSettingsSearchIndex({
      soundEnabled: false,
      supportsSidebarTranslucency: true,
      providers: sampleProviders,
    })

    for (const query of [
      "Bypass permissions",
      "Follow-up behavior",
      "Composer mascot",
      "Default terminal location",
      "Terminal font",
      "Response font",
      "Default transcript view",
      "Translucent sidebar",
      "Ollama",
      "Work OpenAI",
    ]) {
      expect(filterSettingsSearch(index, query).length).toBeGreaterThan(0)
    }

    const apiKeyMatches = filterSettingsSearch(index, "API key")
    expect(apiKeyMatches.some((match) => match.page.key === "providers" && match.target === "Work OpenAI")).toBe(true)
    expect(apiKeyMatches.some((match) => match.page.key === "providers" && match.target === "Custom endpoint")).toBe(true)
  })

  test("falls back Sound volume and Sound preset targets to Streaming sound when disabled", () => {
    const disabledIndex = buildSettingsSearchIndex({
      soundEnabled: false,
      supportsSidebarTranslucency: false,
      providers: [],
    })
    const volumeDisabled = filterSettingsSearch(disabledIndex, "Sound volume")
    expect(volumeDisabled[0]?.target).toBe("Streaming sound")

    const enabledIndex = buildSettingsSearchIndex({
      soundEnabled: true,
      supportsSidebarTranslucency: false,
      providers: [],
    })
    const volumeEnabled = filterSettingsSearch(enabledIndex, "Sound volume")
    expect(volumeEnabled[0]?.target).toBe("Sound volume")

    expect(filterSettingsSearch(disabledIndex, "Translucent sidebar")).toEqual([])
  })
})

describe("composer shortcut rows", () => {
  test("reflects Enter, Modifier+Enter, and multiline send shortcuts accurately", () => {
    expect(composerShortcutRows("enter", true).slice(0, 2)).toEqual([
      { label: "Run instruction", keys: ["Enter"] },
      { label: "New line", keys: ["Shift", "Enter"] },
    ])

    expect(composerShortcutRows("modifier-enter", true).slice(0, 2)).toEqual([
      { label: "Run instruction", keys: ["⌘", "Enter"] },
      { label: "New line", keys: ["Enter"] },
    ])

    for (const [mac, modifier] of [[true, "⌘"], [false, "Ctrl"]] as const) {
      const [send, newline] = composerShortcutRows("modifier-enter-multiline", mac)
      expect(send).toMatchObject({ label: "Run instruction", keys: [modifier, "Enter"] })
      expect(send.description).toMatch(/Enter.*single-line/i)
      expect(newline).toEqual({ label: "New line", keys: ["Shift", "Enter"] })
    }
  })
})

describe("isDefaultAppearance", () => {
  test("returns true for default appearance and equivalent cleared theme overrides", () => {
    expect(isDefaultAppearance(defaultSettings.appearance)).toBe(true)
    expect(
      isDefaultAppearance({
        ...defaultSettings.appearance,
        lightChromeTheme: { presetId: "noa" },
        darkChromeTheme: { presetId: "noa", codeThemeId: "codex" },
      }),
    ).toBe(true)
  })

  test("returns false when appearance deviates from defaults", () => {
    expect(
      isDefaultAppearance({
        ...defaultSettings.appearance,
        theme: "dark",
      }),
    ).toBe(false)

    expect(
      isDefaultAppearance({
        ...defaultSettings.appearance,
        lightChromeTheme: { presetId: "noa", accent: "#339CFF" },
      }),
    ).toBe(false)

    expect(
      isDefaultAppearance({
        ...defaultSettings.appearance,
        contrast: { ...defaultSettings.appearance.contrast, light: 65 },
      }),
    ).toBe(false)
  })

  test("handles missing or legacy null contrast and translucentSidebar fields safely", () => {
    const legacy = {
      ...defaultSettings.appearance,
      contrast: null,
      translucentSidebar: undefined,
    } as unknown as AppSettings["appearance"]
    expect(isDefaultAppearance(legacy)).toBe(true)

    const partialContrast = {
      ...defaultSettings.appearance,
      contrast: { light: 45 },
    } as unknown as AppSettings["appearance"]
    expect(isDefaultAppearance(partialContrast)).toBe(true)
  })
})

describe("personal agent settings", () => {
  test("indexes Personal Agent settings under the dedicated personal page", () => {
    const index = buildSettingsSearchIndex({
      soundEnabled: false,
      supportsSidebarTranslucency: false,
      providers: [],
    })

    const bubbleMatches = filterSettingsSearch(index, "Bubble color")
    expect(bubbleMatches.some((match) => match.page.key === "personal" && match.target === "Bubble color")).toBe(true)

    const tailMatches = filterSettingsSearch(index, "Bubble tail")
    expect(tailMatches.some((match) => match.page.key === "personal" && match.target === "Bubble tail")).toBe(true)

    const avatarMatches = filterSettingsSearch(index, "Muse avatar")
    expect(avatarMatches.some((match) => match.page.key === "personal" && match.target === "Muse avatar")).toBe(true)

    const quietMatches = filterSettingsSearch(index, "quiet")
    expect(quietMatches.some((match) => match.page.key === "personal" && match.target === "Quiet hours")).toBe(true)
  })

  test("resolves known bubble presets and falls back to the default preset", () => {
    expect(findPersonalBubblePreset(undefined).id).toBe(DEFAULT_PERSONAL_BUBBLE_PRESET)
    expect(findPersonalBubblePreset("unknown-preset").id).toBe(DEFAULT_PERSONAL_BUBBLE_PRESET)
    for (const preset of PERSONAL_BUBBLE_PRESETS) {
      expect(findPersonalBubblePreset(preset.id)).toBe(preset)
    }
  })

  test("detects 1-3 standalone emoji messages without matching prose or digits", () => {
    expect(isEmojiOnlyMessage("👍")).toBe(true)
    expect(isEmojiOnlyMessage("🎉 ✨ 🔥")).toBe(true)
    expect(isEmojiOnlyMessage("👨‍👩‍👧‍👦")).toBe(true)
    expect(isEmojiOnlyMessage("🇨🇳")).toBe(true)
    expect(isEmojiOnlyMessage("1️⃣")).toBe(true)
    expect(isEmojiOnlyMessage("😀😁😂😃")).toBe(false)
    expect(isEmojiOnlyMessage("ok 👍")).toBe(false)
    expect(isEmojiOnlyMessage("123")).toBe(false)
    expect(isEmojiOnlyMessage("")).toBe(false)
  })

  test("includes Duet and Warm global theme presets", () => {
    const ids = new Set(THEME_PRESETS.map((preset) => preset.id))
    expect(ids.has("duet")).toBe(true)
    expect(ids.has("warm")).toBe(true)
  })

  test("refuses send flight cleanly on emoji-only, long, folded, RTL, image, or offscreen messages", () => {
    const base = {
      text: "Hello there",
      target: { width: 120, height: 36, top: 200 },
      origin: { width: 420, height: 40, top: 600 },
    }
    expect(shouldRefuseSendFlight(base)).toBeNull()
    expect(shouldRefuseSendFlight({ ...base, reducedMotion: true })).toBe("reducedMotion")
    expect(shouldRefuseSendFlight({ ...base, emojiOnly: true })).toBe("emojiAlone")
    expect(shouldRefuseSendFlight({ ...base, folded: true })).toBe("folded")
    expect(shouldRefuseSendFlight({ ...base, hasImages: true })).toBe("inPieces")
    expect(shouldRefuseSendFlight({ ...base, text: "a".repeat(501) })).toBe("tooLong")
    expect(shouldRefuseSendFlight({ ...base, text: "مرحبا" })).toBe("rightToLeft")
    expect(shouldRefuseSendFlight({ ...base, origin: { width: 420, height: 40, top: 150 } })).toBe("cutByTheField")
  })

  test("splits replies only on explicit thematic breaks while preventing mid-thought splits and orphan short bubbles", () => {
    expect(splitPersonalParagraphs("第一句。\n\n第二句。\n\n第三句。")).toEqual(["第一句。\n\n第二句。\n\n第三句。"])
    expect(splitPersonalParagraphs("看代码：\n\n```ts\nconst a = 1\n\n---\n\nconst b = 2\n```")).toEqual([
      "看代码：\n\n```ts\nconst a = 1\n\n---\n\nconst b = 2\n```",
    ])
    const story = "那给你讲一个真实发生过的事吧。\n\n---\n\n" + "这是一个很长的睡前故事段落，".repeat(20) + "\n\n---\n\n睡吧，晚安。"
    expect(splitPersonalParagraphs(story).length).toBe(3)
    expect(splitPersonalParagraphs("好，我选**统计力学 / 概率论**。下面先讲寓言。\n\n---\n\n**掷币村**\n\n第一段。\n\n第二段。\n\n---\n\n结语。")).toEqual([
      "好，我选**统计力学 / 概率论**。下面先讲寓言。",
      "**掷币村**\n\n第一段。\n\n第二段。",
      "结语。",
    ])
    expect(splitPersonalParagraphs("这是一段非常长的第一部分内容，用来说明背景和上下文细节。\n\n---\n\n另外\n\n---\n\n这是一段非常长的第二部分内容，用来展开接下来的具体安排。")).toEqual([
      "这是一段非常长的第一部分内容，用来说明背景和上下文细节。",
      "另外\n\n这是一段非常长的第二部分内容，用来展开接下来的具体安排。",
    ])
    expect(splitPersonalParagraphs("## 方案对比\n\n---\n\n方案 A 更快，方案 B 更稳。")).toEqual([
      "## 方案对比\n\n方案 A 更快，方案 B 更稳。",
    ])
    expect(splitPersonalParagraphs("下面说几点：\n\n---\n\n1. 先确认日程\n\n2. 再发邮件")).toEqual([
      "下面说几点：\n\n1. 先确认日程\n\n2. 再发邮件",
    ])
    expect(splitPersonalParagraphs("第一部分讲完了。\n\n---\n第二部分开始了。")).toEqual([
      "第一部分讲完了。",
      "第二部分开始了。",
    ])
    expect(splitPersonalParagraphs("看代码：\n\n```markdown\n~~~\n---\n```\n\n结束。")).toEqual([
      "看代码：\n\n```markdown\n~~~\n---\n```\n\n结束。",
    ])
    expect(splitPersonalParagraphs("---")).toEqual([])
    expect(splitPersonalParagraphs("***\n\n正文\n\n___")).toEqual(["正文"])
    expect(splitPersonalParagraphs("Title\n---\n\nBody")).toEqual(["Title\n---\n\nBody"])
    expect(splitPersonalParagraphs("See [guide][1].\n\n---\n\n[1]: https://example.com")).toEqual(["See [guide][1].\n\n[1]: https://example.com"])
    expect(splitPersonalParagraphs("[Note]: This is a note about ergodicity.")).toEqual(["[Note]: This is a note about ergodicity."])
    expect(splitPersonalParagraphs("[Step 1]: Do this first\n\n[Step 2]: Do this next")).toEqual(["[Step 1]: Do this first\n\n[Step 2]: Do this next"])
    expect(splitPersonalParagraphs("第一部分先说结论。\n\n---\n\n第二部分补充一句。\n\n---\n\n" + "正文一".repeat(20) + "\n\n---\n\n" + "正文二".repeat(20) + "\n\n---\n\n" + "正文三".repeat(20))).toEqual([
      "第一部分先说结论。\n\n---\n\n第二部分补充一句。",
      "正文一".repeat(20),
      "正文二".repeat(20),
      "正文三".repeat(20),
    ])
  })

  test("extracts leading blockquote into quoteLine slot", () => {
    expect(splitLeadingQuote("> 明天下午三点开会\n\n帮我改成四点")).toEqual({
      quote: "明天下午三点开会",
      body: "帮我改成四点",
    })
    expect(splitLeadingQuote("普通消息")).toEqual({ body: "普通消息" })
  })
})

describe("localFonts cache and scanning", () => {
  test("caches loaded families synchronously, short-circuits proportional checks, and retries after transient errors", async () => {
    const prevWindow = (globalThis as { window?: unknown }).window
    const prevDocument = (globalThis as { document?: unknown }).document
    const measureCalls: Array<{ font: string; text: string }> = []
    let currentFont = ""
    let attempts = 0
    try {
      resetLocalFontsCache()
      expect(getCachedFontFamilies()).toBeUndefined()

      ;(globalThis as { document?: unknown }).document = {
        createElement: () => ({
          getContext: () => ({
            get font() { return currentFont },
            set font(value: string) { currentFont = value },
            measureText(text: string) {
              measureCalls.push({ font: currentFont, text })
              const isMono = currentFont.includes("JetBrains Mono")
              if (isMono) return { width: 96 }
              return { width: text.startsWith("M") ? 140 : 40 }
            },
          }),
        }),
      }
      ;(globalThis as { window?: unknown }).window = {
        queryLocalFonts: async () => {
          attempts++
          if (attempts === 1) throw new Error("transient failure")
          return [
            { family: "Inter", fullName: "Inter Regular", postscriptName: "Inter-Regular", style: "Regular" },
            { family: "JetBrains Mono", fullName: "JetBrains Mono Regular", postscriptName: "JetBrainsMono-Regular", style: "Regular" },
            { family: "JetBrains Mono", fullName: "JetBrains Mono Bold", postscriptName: "JetBrainsMono-Bold", style: "Bold" },
          ]
        },
      }

      // First call fails transiently and does not pin an empty cache.
      expect(await loadFontFamilies()).toEqual([])
      expect(getCachedFontFamilies()).toBeUndefined()

      // Retry succeeds, sorts families, detects monospaced, and populates the sync cache.
      const loaded = await loadFontFamilies()
      expect(loaded.map((f) => [f.family, f.monospaced, f.faces.length])).toEqual([
        ["Inter", false, 1],
        ["JetBrains Mono", true, 2],
      ])
      expect(getCachedFontFamilies()).toBe(loaded)

      // Proportional font ("Inter") short-circuits before measuring '0000000000'.
      const interTexts = measureCalls.filter((c) => c.font.includes("Inter")).map((c) => c.text)
      expect(interTexts).toEqual(["MMMMMMMMMM", "iiiiiiiiii"])

      // Subsequent call returns the cached result without re-querying.
      expect(await loadFontFamilies()).toBe(loaded)
      expect(attempts).toBe(2)
    } finally {
      resetLocalFontsCache()
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDocument
    }
  })
})
