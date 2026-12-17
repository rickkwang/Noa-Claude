import { Lexer } from 'marked'

/**
 * A `^`-anchored rule that only tries index 0. JavaScriptCore keeps retrying
 * some of marked's anchored block rules at every later index of the remaining
 * document, which makes lexing quadratic in document length. Sticky matching
 * from index 0 accepts exactly the same input.
 */
class AnchoredRule extends RegExp {
  override exec(source: string): RegExpExecArray | null {
    this.lastIndex = 0
    return super.exec(source)
  }
}

let anchored = false

/** Make marked's block lexing linear in document length. Idempotent. */
export function anchorMarkedBlockRules(): void {
  if (anchored) return
  anchored = true
  for (const rules of Object.values(Lexer.rules.block) as Record<string, RegExp>[]) {
    for (const [name, rule] of Object.entries(rules)) {
      if (rule instanceof RegExp && rule.source.startsWith('^') && !/[gmy]/.test(rule.flags)) {
        rules[name] = new AnchoredRule(rule.source, `${rule.flags}y`)
      }
    }
  }
}
