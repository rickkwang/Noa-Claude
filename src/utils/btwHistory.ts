/**
 * Session-scoped /btw history. Earlier side questions are shown above the
 * current one in the /btw panel and replayed as prior turns to the next side
 * question, so follow-ups ("and what about X?") have something to refer to.
 * They are also kept in the session's transcript, so they are back when it is
 * resumed.
 *
 * Leaf module: clearSessionCaches imports it at startup.
 */

export type BtwExchange = {
  question: string
  response: string
  /** The subagent whose transcript it was asked from; unset for the main conversation. */
  agentId?: string
}

const MAX_EXCHANGES = 20

/** A question whose panel was hidden before its answer was read. */
export type HiddenQuestion = { abort: () => void }

export class BtwHistory {
  exchanges: readonly BtwExchange[] = []
  readonly hidden: HiddenQuestion[] = []
  /** Whether the exchanges saved in the transcript have been read in. */
  loaded = false

  replace(exchanges: readonly BtwExchange[]): void {
    this.exchanges = exchanges
  }

  append(question: string, response: string, agentId?: string): void {
    this.exchanges = [
      ...this.exchanges,
      { question, response, ...(agentId && { agentId }) },
    ].slice(-MAX_EXCHANGES)
  }
}

let history = new BtwHistory()

export function getBtwHistory(): BtwHistory {
  return history
}

export function resetBtwHistory(): void {
  for (const question of history.hidden) question.abort()
  history = new BtwHistory()
}
