import { describe, expect, test } from "bun:test"
import { splitSensitiveText } from "../src/lib/keyMasking"

describe("keyMasking", () => {
  test("returns null for ordinary text with zero false positives", () => {
    expect(splitSensitiveText("Hello world, let's check the calendar at 9am.")).toBeNull()
    expect(splitSensitiveText("Commit sha 8a7f9c0d1e2b3a4c5d6e7f8091a2b3c4d5e6f7a8")).toBeNull()
    expect(splitSensitiveText("Use sk-ant-short or AIzaTooShort as a placeholder")).toBeNull()
  })

  test("detects common API keys and tokens without clobbering surrounding prose", () => {
    const anthropic = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"
    const segments = splitSensitiveText(`My key is ${anthropic} please save it`)
    expect(segments).toEqual([
      { type: "text", value: "My key is " },
      { type: "secret", kind: "Anthropic API key", value: anthropic },
      { type: "text", value: " please save it" },
    ])
  })

  test("detects multiple distinct secret kinds in one string", () => {
    const gh = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"
    const aws = "AKIAIOSFODNN7EXAMPLE"
    const stripe = ["sk", "live", "51H8x9y2z3a4b5c6d7e8f9g0h"].join("_")
    const slack = ["xoxb", "1234567890", "1234567890", "abcdefghijklmno"].join("-")
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"

    const text = `gh=${gh} aws=${aws} stripe=${stripe} slack=${slack} jwt=${jwt}`
    const secrets = splitSensitiveText(text)?.filter((s) => s.type === "secret")
    expect(secrets?.map((s) => s.kind)).toEqual([
      "GitHub token",
      "AWS access key",
      "Stripe API key",
      "Slack token",
      "JWT",
    ])
  })

  test("detects PEM private keys", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----"
    const segments = splitSensitiveText(`Here:\n${pem}\ndone`)
    expect(segments).toEqual([
      { type: "text", value: "Here:\n" },
      { type: "secret", kind: "private key", value: pem },
      { type: "text", value: "\ndone" },
    ])
  })
})
