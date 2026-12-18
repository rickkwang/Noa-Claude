// A null previous poll seeds the baseline without announcing existing runs.
function diffRuns(previous, runs) {
  const next = new Map()
  const notices = []
  for (const run of runs) {
    const before = previous?.get(run.runtimeId)
    const waiting = new Set(run.waitingKinds ?? [])
    // A stopped turn is not a finished one; it is flagged while busy, which the last busy poll saw.
    const interrupted = run.interrupted === true || before?.interrupted === true
    const silentScheduled = run.silentScheduled === true || before?.silentScheduled === true
    if (previous) {
      if (before?.busy && !run.busy && !interrupted && (!silentScheduled || run.failed)) {
        notices.push({ kind: run.failed ? 'failed' : 'turn', title: run.title, ...(run.cwd !== undefined && { cwd: run.cwd }) })
      }
      for (const kind of waiting) if (!before?.waiting.has(kind)) notices.push({ kind, title: run.title, ...(run.cwd !== undefined && { cwd: run.cwd }) })
    }
    next.set(run.runtimeId, { busy: run.busy, waiting, title: run.title, cwd: run.cwd, interrupted: run.interrupted === true, failed: run.failed === true, silentScheduled })
  }
  // A run that finishes and is dropped from the list between two polls still completed.
  if (previous) {
    for (const [id, before] of previous) {
      if (!next.has(id) && before.busy && !before.interrupted && (!before.silentScheduled || before.failed)) {
        notices.push({ kind: before.failed ? 'failed' : 'turn', title: before.title, ...(before.cwd !== undefined && { cwd: before.cwd }) })
      }
    }
  }
  return { next, notices }
}

const MAX_SEEN_BRIEFINGS = 200

// A null previous poll seeds the baseline without announcing existing briefings.
function diffBriefings(previous, briefings, personalCwd) {
  const items = Array.isArray(briefings) ? briefings : []
  const next = new Set(previous ?? [])
  const notices = []
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id) continue
    if (
      previous
      && !previous.has(item.id)
      && !item.read
      && !item.shelved
      && !item.waiting
      && item.result !== 'failed'
      && item.result !== 'completed'
    ) {
      const text = typeof item.message === 'string' ? item.message.replace(/\s+/g, ' ').trim() : ''
      const body = text.length > 200 ? `${text.slice(0, 200)}…` : text
      notices.push({
        kind: 'briefing',
        title: item.title || 'New briefing',
        ...(body && { body }),
        ...(personalCwd !== undefined && { cwd: personalCwd }),
      })
    }
    next.add(item.id)
  }
  while (next.size > MAX_SEEN_BRIEFINGS) {
    const oldest = next.values().next().value
    if (oldest === undefined) break
    next.delete(oldest)
  }
  return { next, notices }
}

module.exports = { diffRuns, diffBriefings }
