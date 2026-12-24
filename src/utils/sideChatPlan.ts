/** What a side chat's own plan file puts before the name of its parent's. */
export const sideChatPlanPrefix = (sessionId: string): string =>
  `${sessionId.slice(0, 8)}-`
