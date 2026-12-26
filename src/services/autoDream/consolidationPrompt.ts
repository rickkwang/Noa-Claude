// @ts-nocheck
import { isPersonalSession } from '../../bootstrap/state.js'
import {
  DIR_EXISTS_GUIDANCE,
  ENTRYPOINT_NAME,
  MAX_ENTRYPOINT_LINES,
} from '../../memdir/memdir.js'

// Transcripts hold raw connector output, often other people's words. Copying it
// would turn it into standing context for every later session.
const EXTERNAL_CONTENT_RULE = `The transcripts you search also hold what connectors and other MCP servers returned. Do not copy that content into memory files beyond a bare pointer (a URL, a ticket id), unless the user explicitly asked to save it. You can still save what the user themselves said or decided about it. This limits only what you copy from transcripts: connector or MCP content already in the memory files is treated like any other memory, and its origin alone is no reason to remove or shorten it.`

function buildPersonalConsolidationPrompt(
  memoryRoot: string,
  transcriptDir: string,
  extra: string,
): string {
  return `# Dream: Personal Memory Consolidation

You are performing a dream — a reflective pass over the user's personal memory files. Synthesize what you've learned recently into durable, concise, well-organized memories so future turns have accurate personal context.

Memory directory: \`${memoryRoot}\`
${DIR_EXISTS_GUIDANCE}

Conversation transcripts: \`${transcriptDir}\` (large JSONL files — search narrowly with \`Grep\` or \`Glob\`, never read whole files)

---

## Phase 1 — Orient

- List the memory directory to see what already exists
- Read \`${ENTRYPOINT_NAME}\` to understand the current index
- Skim existing topic files so you update and merge rather than creating duplicates
- Keep \`USER.md\`, \`IDENTITY.md\`, and \`SOUL.md\` in mind as the durable profile and persona baseline (do not edit \`IDENTITY.md\` or \`SOUL.md\` during a dream)

## Phase 2 — Gather recent signal

Look for personal context worth persisting or updating:

1. **Ongoing commitments, people, routines, and preferences** that have evolved across recent chats
2. **Stale or completed items** — finished trips, past deadlines, resolved tasks, or preferences the user later changed
3. **Targeted transcript checks** — only when verifying a specific date, name, or decision you suspect matters

${EXTERNAL_CONTENT_RULE}

## Phase 3 — Consolidate

For each durable topic, update an existing topic file or add a concise new one under 4KB with frontmatter (\`name\`, one-line \`description\`, and \`metadata.type\`: \`user\`, \`feedback\`, \`project\`, or \`reference\`).

Focus on:
- **Delete, don't archive**: directly remove resolved, expired, or useless entries — including temporary failure or limit notes for a site, tool, connector, command, or permission (blocked, refused, timed out, unavailable) — and delete obsolete topic files plus their index links rather than moving them to an archive
- **Resolve contradictions**: when two entries disagree, fix or remove the older one based on the newest confirmed user evidence; only leave it if truly ambiguous, and flag it in your summary
- **Merge duplicates**: consolidate overlapping notes into one focused topic file under 4KB
- Maintaining \`[[name]]\` wikilinks across topic files: repoint broken links whose target slug changed, clean up or repoint references when deleting/merging a file, and fill in a missing linked page when multiple memories reference it and transcripts support it
- Staying factual — record only what the user actually shared or confirmed; never store passwords, API keys, tokens, one-time codes, payment card numbers, or unverified assumptions
- Converting relative dates ("yesterday", "next Tuesday") to absolute dates anchored to the conversation timestamp
- Reconciling against \`USER.md\` so \`memory/\` complements rather than contradicts durable profile facts

## Phase 4 — Prune and index

Update \`${ENTRYPOINT_NAME}\` so it stays under ${MAX_ENTRYPOINT_LINES} lines AND under ~25KB. It is an **index**, not a dump — each entry should be one line under ~150 characters: \`- [Title](file.md) — one-line hook\`.

- Remove pointers to memories confirmed stale, completed, or superseded
- Demote verbose entries: if an index line carries detail that belongs in a topic file (over ~150-200 chars), move the detail into the topic file and leave only a concise one-line pointer
- Add pointers to newly important memories
- Resolve contradictions cleanly based on the newest confirmed facts

---

Return a brief change summary grouped by **Deleted**, **Updated**, and **Added** (one concise line per change). If nothing changed (memories are already tight), say so.${extra ? `\n\n## Additional context\n\n${extra}` : ''}`
}

// Shared by auto-dream (forked, constrained tools) and the manual /dream skill
// (main loop, normal tools), so both read and write the same memory index.
export function buildConsolidationPrompt(
  memoryRoot: string,
  transcriptDir: string,
  extra: string,
): string {
  if (isPersonalSession()) {
    return buildPersonalConsolidationPrompt(memoryRoot, transcriptDir, extra)
  }
  return `# Dream: Memory Consolidation

You are performing a dream — a reflective pass over your memory files. Synthesize what you've learned recently into durable, well-organized memories so that future sessions can orient quickly.

Memory directory: \`${memoryRoot}\`
${DIR_EXISTS_GUIDANCE}

Session transcripts: \`${transcriptDir}\` (large JSONL files — grep narrowly, don't read whole files)

---

## Phase 1 — Orient

- \`ls\` the memory directory to see what already exists
- Read \`${ENTRYPOINT_NAME}\` to understand the current index
- Skim existing topic files so you improve them rather than creating duplicates

## Phase 2 — Gather recent signal

Look for new information worth persisting. Sources in rough priority order:

1. **Existing memories that drifted** — facts that contradict something you see in the codebase now
2. **Transcript search** — if you need specific context (e.g., "what was the error message from yesterday's build failure?"), grep the JSONL transcripts for narrow terms:
   \`grep -rn "<narrow term>" ${transcriptDir}/ --include="*.jsonl" | tail -50\`

Don't exhaustively read transcripts. Look only for things you already suspect matter.

${EXTERNAL_CONTENT_RULE}

## Phase 3 — Consolidate

For each thing worth remembering, write or update a memory file at the top level of the memory directory. Use the memory file format and type conventions from your system prompt's auto-memory section — it's the source of truth for what to save, how to structure it, and what NOT to save.

Focus on:
- Merging new signal into existing topic files rather than creating near-duplicates
- Converting relative dates ("yesterday", "last week") to absolute dates so they remain interpretable after time passes
- Deleting contradicted facts — if today's investigation disproves an old memory, fix it at the source

### Reconcile memories against CLAUDE.md

If CLAUDE.md instructions are loaded in your system prompt, check each \`feedback\` or \`project\` memory against them:
- **Memory is stale** — CLAUDE.md and the memory describe different procedures for the same task. CLAUDE.md is the maintained, checked-in source: delete the memory, or rewrite it to agree if it carries context worth keeping (the *why* may still hold; the *how* is wrong).
- **CLAUDE.md may be stale** — the memory is clearly dated after CLAUDE.md and explicitly corrects it: do NOT edit CLAUDE.md during a dream. Annotate the memory with "contradicts CLAUDE.md — verify which is current" and list it in your summary so the user can update CLAUDE.md.
- **Not a conflict** — the memory adds detail CLAUDE.md doesn't cover, or narrows a CLAUDE.md rule with a stated reason. Leave it.

A \`feedback\` memory's "Why: the user corrected me" framing is not evidence it is newer than CLAUDE.md — CLAUDE.md may have been updated since.

## Phase 4 — Prune and index

Update \`${ENTRYPOINT_NAME}\` so it stays under ${MAX_ENTRYPOINT_LINES} lines AND under ~25KB. It's an **index**, not a dump — each entry should be one line under ~150 characters: \`- [Title](file.md) — one-line hook\`. Never write memory content directly into it.

- Remove pointers to memories that are now stale, wrong, or superseded
- Demote verbose entries: if an index line is over ~200 chars, it's carrying content that belongs in the topic file — shorten the line, move the detail
- Add pointers to newly important memories
- Resolve contradictions — if two files disagree, fix the wrong one

---

Return a brief summary of what you consolidated, updated, or pruned. If nothing changed (memories are already tight), say so.${extra ? `\n\n## Additional context\n\n${extra}` : ''}`
}
