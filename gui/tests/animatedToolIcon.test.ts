import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AnimatedToolIcon, summaryAnimatedIcon, toolAnimatedIcon, type SpriteIconName } from "../src/components/AnimatedToolIcon"
import { ToolCard } from "../src/components/ToolCard"

const GUI_ROOT = resolve(import.meta.dir, "..")

test("toolAnimatedIcon maps every Noa tool and shell step to the expected Codex animation", () => {
  expect(toolAnimatedIcon({ name: "Bash", status: "running", input: { command: "bun test" } })).toBe("code-thinking")
  expect(toolAnimatedIcon({ name: "Bash", status: "stopped", input: { command: "bun test" } })).toBeNull()
  expect(toolAnimatedIcon({ name: "Bash", status: "running", input: { command: "cat a.ts" } }, { kind: "read", name: "a.ts" })).toBe("reading")
  expect(toolAnimatedIcon({ name: "Bash", status: "running", input: { command: "rg foo" } }, { kind: "search", query: "foo" })).toBe("search")
  expect(toolAnimatedIcon({ name: "Bash", status: "running", input: { command: "ls src" } }, { kind: "list", path: "src" })).toBe("code-searching")

  expect(toolAnimatedIcon({ name: "Read", status: "running", input: { file_path: "src/App.tsx" } })).toBe("reading")
  expect(toolAnimatedIcon({ name: "Read", status: "running", input: { file_path: "shot.png" } })).toBe("image-scanning")
  expect(toolAnimatedIcon({ name: "ViewImage", status: "running", input: {} })).toBe("image-scanning")
  expect(toolAnimatedIcon({ name: "Skill", status: "running", input: {} })).toBe("reading")

  expect(toolAnimatedIcon({ name: "Grep", status: "running", input: { pattern: "foo" } })).toBe("search")
  expect(toolAnimatedIcon({ name: "Glob", status: "running", input: { pattern: "**/*.ts" } })).toBe("code-searching")
  expect(toolAnimatedIcon({ name: "List", status: "running", input: {} })).toBe("code-searching")

  expect(toolAnimatedIcon({ name: "Edit", status: "running", input: { file_path: "a.ts" } })).toBe("edit-files")
  expect(toolAnimatedIcon({ name: "MultiEdit", status: "running", input: { file_path: "a.ts" } })).toBe("edit-files")
  expect(toolAnimatedIcon({ name: "Write", status: "running", input: { file_path: "a.ts" } })).toBe("edit-files")

  expect(toolAnimatedIcon({ name: "WebSearch", status: "running", input: { query: "codex" } })).toBe("web-search")
  expect(toolAnimatedIcon({ name: "WebFetch", status: "running", input: { url: "https://example.com" } })).toBe("navigate")

  expect(toolAnimatedIcon({ name: "Agent", status: "running", input: {} })).toBeNull()
  expect(toolAnimatedIcon({ name: "Task", status: "running", input: {} })).toBeNull()

  expect(toolAnimatedIcon({ name: "mcp__noa_session__list_sessions", status: "running", input: {} })).toBe("history")
  expect(toolAnimatedIcon({ name: "mcp__playwright__browser_click", status: "running", input: {} })).toBe("computer")
  expect(toolAnimatedIcon({ name: "mcp__memory__save", status: "running", input: {} })).toBe("memory")
  expect(toolAnimatedIcon({ name: "mcp__gen__generate_image", status: "running", input: {} })).toBe("image-generation")
  expect(toolAnimatedIcon({ name: "mcp__deep__research_topic", status: "running", input: {} })).toBe("deep-research")
  expect(toolAnimatedIcon({ name: "mcp__custom__do_thing", status: "running", input: {} })).toBe("code-thinking")
})

test("summaryAnimatedIcon covers every ActivityGroup summary kind", () => {
  expect(summaryAnimatedIcon("edits")).toBe("edit-files")
  expect(summaryAnimatedIcon("images")).toBe("image-scanning")
  expect(summaryAnimatedIcon("commands")).toBe("code-thinking")
  expect(summaryAnimatedIcon("reads")).toBe("reading")
  expect(summaryAnimatedIcon("web")).toBe("web-search")
  expect(summaryAnimatedIcon("tools")).toBe("code-thinking")
  expect(summaryAnimatedIcon(undefined)).toBe("code-thinking")
})

test("all 11 webp sprite sheets exist, are valid WebP files, and have matching CSS rules", () => {
  const files = [
    "code-searching.webp",
    "code-thinking.webp",
    "computer.webp",
    "deep-research.webp",
    "history.webp",
    "image-generation.webp",
    "image-scanning.webp",
    "internal-knowledge.webp",
    "memory.webp",
    "navigate.webp",
    "web-search.webp",
  ]
  for (const file of files) {
    const buf = readFileSync(resolve(GUI_ROOT, "src/assets/activity-icons", file))
    expect(buf.byteLength).toBeGreaterThan(1000)
    expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(buf.subarray(8, 12).toString("ascii")).toBe("WEBP")
  }

  const css = readFileSync(resolve(GUI_ROOT, "src/styles/noa.css"), "utf8")
  const variants: SpriteIconName[] = [
    "code-searching",
    "code-thinking",
    "computer",
    "deep-research",
    "history",
    "image-generation",
    "image-scanning",
    "internal-knowledge",
    "memory",
    "navigate",
    "reading",
    "web-search",
  ]
  for (const variant of variants) {
    expect(css).toContain(`.noa-anim-${variant}`)
  }
  expect(css).toContain(".noa-anim-search")
  expect(css).toContain(".noa-anim-edit-files")
  expect(css).toContain("@keyframes noa-anim-lens-turn")
  expect(css).toContain("@keyframes noa-anim-pencil-write")
})

test("AnimatedToolIcon and ToolCard render active outline animations and static fallback cleanly", () => {
  const searchActive = renderToStaticMarkup(
    createElement(AnimatedToolIcon, {
      icon: createElement("svg"),
      animated: "search",
      active: true,
      size: 16,
    }),
  )
  expect(searchActive).toContain('data-animated-tool-icon="search"')
  expect(searchActive).toContain("noa-anim-search")
  expect(searchActive).toContain("M4 0A4 3.91")

  const editActive = renderToStaticMarkup(
    createElement(AnimatedToolIcon, {
      icon: createElement("svg"),
      animated: "edit-files",
      active: true,
      size: 16,
    }),
  )
  expect(editActive).toContain('data-animated-tool-icon="edit-files"')
  expect(editActive).toContain("noa-anim-edit-files")

  const doneCard = renderToStaticMarkup(
    createElement(ToolCard, {
      block: { id: "t1", kind: "tool", name: "Grep", input: { pattern: "foo" }, status: "done" },
    }),
  )
  expect(doneCard).toContain('data-animated-tool-icon="static"')
  expect(doneCard).not.toContain("noa-anim-search")

  const runningCard = renderToStaticMarkup(
    createElement(ToolCard, {
      block: { id: "t2", kind: "tool", name: "Grep", input: { pattern: "foo" }, status: "running" },
      active: true,
    }),
  )
  expect(runningCard).toContain('data-animated-tool-icon="search"')
  expect(runningCard).toContain("noa-anim-search")
})
