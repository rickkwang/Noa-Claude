// Read receipts for Personal messages sent in this window: Delivered once the bubble has landed, Read once the
// assistant has taken the message in, and dismissed once the typing bubble or reply takes over. They live outside
// React because the transcript is keyed by session and remounts when a draft session gets its id.
export type PersonalReceipt = { landed?: boolean; readAt?: number; dismissed?: boolean }

const receipts = new Map<string, PersonalReceipt>()

export const personalReceipts = {
  get: (id: string) => receipts.get(id),
  // A message this window sent, before its bubble has landed.
  markSent: (id: string) => { if (!receipts.has(id)) receipts.set(id, {}) },
  update: (id: string, patch: PersonalReceipt) => {
    const next = { ...receipts.get(id), ...patch }
    receipts.set(id, next)
    return next
  },
  snapshot: () => new Map(receipts),
}
