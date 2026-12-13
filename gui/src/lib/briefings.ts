import type { PersonalUpdate } from "../api"

const RECENT_COUNT = 3
const RECENT_AGE_MS = 48 * 60 * 60 * 1_000

export function needsBriefingInput(item: PersonalUpdate): boolean {
  return !item.resolved && !!(item.waiting || item.choices?.length)
}

export interface BriefingGroup {
  key: string
  items: PersonalUpdate[]
}

function groupBriefings(entries: PersonalUpdate[], scope: "recent" | "older"): BriefingGroup[] {
  const groups = new Map<string, BriefingGroup>()
  for (const item of entries) {
    const source = item.scheduleId ? `schedule:${item.scheduleId}`
      : item.result ? `run:${item.sessionId}` : `notice:${item.id}`
    const key = `${scope}:${item.shelved ? "cleared" : "active"}:${source}`
    const group = groups.get(key)
    if (group) group.items.push(item)
    else groups.set(key, { key, items: [item] })
  }
  return [...groups.values()]
}

// Entries arrive oldest first. Cap the visible groups, not the arrivals, so one routine cannot crowd out other work.
export function partitionBriefings(updates: PersonalUpdate[], now = Date.now()) {
  const ordered = [...updates].reverse()
  const pending = ordered.filter(needsBriefingInput)
  const history = ordered.filter((item) => !needsBriefingInput(item))
  const recentGroups = groupBriefings(history.filter((item) => !item.shelved && now - item.at < RECENT_AGE_MS), "recent").slice(0, RECENT_COUNT)
  const recentIds = new Set(recentGroups.flatMap((group) => group.items.map((item) => item.id)))
  const older = history.filter((item) => !recentIds.has(item.id))
  return {
    pending,
    recent: recentGroups.map((group) => group.items[0]!),
    older,
    recentGroups,
    olderGroups: groupBriefings(older, "older"),
  }
}

export function briefingText(update: PersonalUpdate) {
  const legacyRun = !update.result && update.title.startsWith("Coding · ") ? update.message.match(/^(?:Finished|Failed in) "([^"<>]{1,160})":?\s*/) : null
  const title = legacyRun?.[1] ?? update.title
  const failed = update.result === "failed"
    || (!update.result && update.title.startsWith("Coding · ") && update.message.startsWith('Failed in "'))
    || (!update.result && update.message.startsWith(`Scheduled task "${update.title}" failed`))
  if (failed) {
    const message = /subscription_sharing_usage_limit_exceeded|usage limit/i.test(update.message) ? "The usage limit was reached."
      : /produced no response/i.test(update.message) ? "The run ended without a reply."
        : "This run didn’t finish."
    return { title, message, failed, isRun: true }
  }
  const message = legacyRun ? update.message.slice(legacyRun[0].length).split(/\s#{2,6}\s/)[0]?.trim() : update.message
  return { title, message: message || update.message, failed, isRun: !!(update.result || legacyRun) }
}
