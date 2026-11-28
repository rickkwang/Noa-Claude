import { describe, expect, test } from "bun:test"
import { collectAutoModeDenials, parseAutoModeDenial } from "../src/agent/autoModeDenial"
import type { Turn } from "../src/agent/reducer"
import {
  buildClassifierOverflowMessage,
  buildClassifierRefusalMessage,
  buildClassifierUnavailableMessage,
  buildYoloRejectionMessage,
} from "../../src/utils/messages"

describe("parseAutoModeDenial", () => {
  test("parses a classifier verdict block and strips agent guidance", () => {
    const output = buildYoloRejectionMessage("[Git Destructive] Force-pushing to main rewrites shared history", "Bash")

    expect(parseAutoModeDenial({ status: "error", output })).toEqual({
      kind: "blocked",
      label: "Blocked by auto mode",
      category: "Git Destructive",
      reason: "Force-pushing to main rewrites shared history",
    })
  })

  test("parses a severity-mode category-only verdict cleanly", () => {
    const output = buildYoloRejectionMessage("[Git Destructive]")

    expect(parseAutoModeDenial({ status: "error", output })).toEqual({
      kind: "blocked",
      label: "Blocked by auto mode",
      category: "Git Destructive",
      reason: "Git Destructive",
    })
  })

  test("parses a safeguard refusal", () => {
    const output = buildClassifierRefusalMessage(
      "Auto mode could not evaluate this action and is blocking it for safety — a safety check separate from auto mode blocked this request",
    )

    const parsed = parseAutoModeDenial({ status: "error", output })
    expect(parsed).toMatchObject({
      kind: "refused",
      label: "Blocked by auto mode",
    })
    expect(parsed?.reason).not.toContain("This is not a judgment")
  })

  test("parses temporary classifier unavailability", () => {
    const output = buildClassifierUnavailableMessage("Bash", "claude-sonnet-5", "http_529")

    expect(parseAutoModeDenial({ status: "error", output })).toEqual({
      kind: "unavailable",
      label: "Not checked by auto mode",
      reason:
        "This did not run because claude-sonnet-5 was temporarily unavailable (overloaded) for auto mode’s check, not because anything was found unsafe.",
    })
  })

  test("parses every classifier context overflow message", () => {
    for (const [compactPending, promptsAvailable] of [[true, true], [false, true], [true, false]]) {
      const output = buildClassifierOverflowMessage("Bash", compactPending, promptsAvailable)
      expect(parseAutoModeDenial({ status: "error", output })).toEqual({
        kind: "overflow",
        label: "Not checked by auto mode",
        reason:
          "This did not run because the conversation is too long for auto mode’s check. Noa compacts the conversation before the next request.",
      })
    }
  })

  test("ignores non-error blocks and ordinary tool errors", () => {
    expect(parseAutoModeDenial({ status: "done", output: "ok" })).toBeUndefined()
    expect(
      parseAutoModeDenial({ status: "error", output: "Exit code 1\ncommand not found" }),
    ).toBeUndefined()
  })
})

describe("collectAutoModeDenials", () => {
  test("collects recent denials in reverse chronological order", () => {
    const turns: Turn[] = [
      {
        role: "assistant",
        id: "t1",
        streaming: false,
        blocks: [
          {
            kind: "tool",
            id: "u1",
            name: "Bash",
            input: { command: "git push --force origin main" },
            partialJson: "",
            status: "error",
            output:
              "Permission for this action was denied by the Noa Claude auto mode classifier. Reason: [Git Destructive] Force push to main. If you have other tasks that don't depend on this action, continue working on those.",
          },
          {
            kind: "tool",
            id: "u2",
            name: "Bash",
            input: { command: "ls" },
            partialJson: "",
            status: "done",
            output: "README.md",
          },
        ],
      },
      {
        role: "assistant",
        id: "t2",
        streaming: false,
        blocks: [
          {
            kind: "tool",
            id: "u3",
            name: "Write",
            input: { file_path: "/etc/hosts" },
            partialJson: "",
            status: "error",
            output:
              "Permission for this action was denied by the Noa Claude auto mode classifier. Reason: [System Modification] Writing outside workspace.",
          },
        ],
      },
    ]

    const denials = collectAutoModeDenials(turns)
    expect(denials.map((d) => d.id)).toEqual(["u3", "u1"])
    expect(denials[0]).toMatchObject({
      toolName: "Write",
      target: "/etc/hosts",
      category: "System Modification",
    })
    expect(denials[1]).toMatchObject({
      toolName: "Bash",
      target: "git push --force origin main",
      category: "Git Destructive",
    })
  })
})
