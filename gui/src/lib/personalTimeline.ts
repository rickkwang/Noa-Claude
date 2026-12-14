import type { Block, Turn } from "../agent/reducer"

type UserTurn = Extract<Turn, { role: "user" }>
type AssistantTurn = Extract<Turn, { role: "assistant" }>
export type PersonalTimelineTurn = UserTurn | (AssistantTurn & { continuationOf?: string; hasContinuation?: boolean })

function publishedText(block: Block) {
  return block.kind === "text" && block.done !== false && block.sentAt !== undefined && block.text.trim() ? block : undefined
}

type DeliveryStamp = { sentAt?: number; deliveryOrder?: number }

function compareDelivery(a: DeliveryStamp, b: DeliveryStamp): number {
  if (a.sentAt === undefined || b.sentAt === undefined) return 0
  return a.sentAt - b.sentAt || (a.deliveryOrder !== undefined && b.deliveryOrder !== undefined ? a.deliveryOrder - b.deliveryOrder : 0)
}

// The agent's transcript stays in turn order. Personal chat presents completed text in delivery order,
// keeping already visible content in place and preserving late text’s prompt ownership internally.
export function personalTimeline(turns: Turn[]): PersonalTimelineTurn[] {
  const prompts: { turn: UserTurn; index: number }[] = []
  for (const [index, turn] of turns.entries()) if (turn.role === "user") prompts.push({ turn, index })
  if (prompts.length < 2) return turns

  const moved = new Map<number, Set<number>>()
  const insertions = new Map<number, Map<number, (AssistantTurn & { continuationOf: string })[]>>()
  const firstPromptByMessage = new Map<string, number>()
  let promptIndex = -1
  for (const [index, turn] of turns.entries()) {
    if (turn.role === "user") { promptIndex++; continue }
    let source = promptIndex
    if (turn.messageId && source >= 0) {
      source = firstPromptByMessage.get(turn.messageId) ?? source
      firstPromptByMessage.set(turn.messageId, source)
    }
    if (source < 0 || source === prompts.length - 1 || turn.interrupted || turn.incomplete || turn.error) continue
    for (const [blockIndex, block] of turn.blocks.entries()) {
      const published = publishedText(block)
      if (!published) continue
      let destination = promptIndex
      // Choose the newest prompt actually published before this block. Undated legacy turns
      // keep their canonical ordering. Equal timestamps use the order of publication.
      while (destination + 1 < prompts.length) {
        if (compareDelivery(prompts[destination + 1]!.turn, published) >= 0) break
        destination++
      }
      if (destination <= source) continue
      const slots = moved.get(index) ?? new Set<number>()
      slots.add(blockIndex)
      moved.set(index, slots)
      const end = prompts[destination + 1]?.index ?? turns.length
      let insertAt = end, beforeBlock = 0
      outer: for (let row = prompts[destination]!.index + 1; row < end; row++) {
        const candidate = turns[row]!
        if (candidate.role !== "assistant") continue
        for (const [offset, upcoming] of candidate.blocks.entries()) {
          const next = publishedText(upcoming)
          if ((next && compareDelivery(next, published) > 0) || (upcoming.kind === "text" && upcoming.done === false)) {
            insertAt = row
            beforeBlock = offset
            break outer
          }
        }
      }
      const row = insertions.get(insertAt) ?? new Map()
      const group = row.get(beforeBlock) ?? []
      group.push({
        role: "assistant", id: `personal-continuation:${turn.id}:${blockIndex}`,
        blocks: [block], streaming: turn.streaming, continuationOf: prompts[source]!.turn.id,
      })
      row.set(beforeBlock, group)
      insertions.set(insertAt, row)
    }
  }
  if (!moved.size) return turns

  const timeline: PersonalTimelineTurn[] = []
  function insert(index: number, offset: number) {
    const batch = insertions.get(index)?.get(offset)
    if (batch) timeline.push(...batch.sort((a, b) => compareDelivery(publishedText(a.blocks[0]!)!, publishedText(b.blocks[0]!)!)))
  }
  for (const [index, turn] of turns.entries()) {
    if (!moved.has(index) && !insertions.has(index)) { timeline.push(turn); continue }
    if (turn.role === "user") { insert(index, 0); timeline.push(turn); continue }
    const slots = moved.get(index)
    let blocks: Block[] = [], start = 0, emitted = false
    const flush = (final = false) => {
      if (blocks.length || (final && !emitted && (turn.streaming || turn.error))) {
        timeline.push({
          ...turn, id: emitted ? `${turn.id}:personal:${start}` : turn.id, blocks,
          ...(slots && { hasContinuation: true }),
          ...(!final && { streaming: false, error: undefined }),
        })
        emitted = true
      }
      blocks = []
    }
    for (const [offset, block] of turn.blocks.entries()) {
      if (insertions.get(index)?.has(offset)) {
        flush()
        insert(index, offset)
        start = offset
      }
      if (!slots?.has(offset)) blocks.push(block)
    }
    flush(true)
  }
  insert(turns.length, 0)
  return timeline
}
