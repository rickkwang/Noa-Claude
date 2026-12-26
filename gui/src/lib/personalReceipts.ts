// Read receipts for Personal messages sent in this window: Read once the bubble has landed, kept visible
// while the typing indicator pulses, and dismissed once the reply arrives. They live outside React because
// the transcript is keyed by session and remounts when a draft session gets its id.
export type PersonalReceipt = { sentAt?: number; landed?: boolean; landedAt?: number; readAt?: number; dismissed?: boolean }

const receipts = new Map<string, PersonalReceipt>()

export const personalReceipts = {
  get: (id: string) => receipts.get(id),
  // A message this window sent, before its bubble has landed.
  markSent: (id: string) => { if (!receipts.has(id)) receipts.set(id, { sentAt: Date.now() }) },
  update: (id: string, patch: PersonalReceipt) => {
    const next = { ...receipts.get(id), ...patch }
    receipts.set(id, next)
    return next
  },
  snapshot: () => new Map(receipts),
}
