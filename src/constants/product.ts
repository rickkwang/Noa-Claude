export const PRODUCT_URL = 'https://github.com/rickkwang/Noa-Claude'

export const CLAUDE_AI_BASE_URL = 'https://claude.ai'
export const CLAUDE_AI_LOCAL_BASE_URL = 'http://localhost:4000'

export function isRemoteSessionStaging(
  _sessionId?: string,
  _ingressUrl?: string,
): boolean {
  return false
}

export function isRemoteSessionLocal(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_local_') === true ||
    ingressUrl?.includes('localhost') === true
  )
}

export function getClaudeAiBaseUrl(
  sessionId?: string,
  ingressUrl?: string,
): string {
  if (isRemoteSessionLocal(sessionId, ingressUrl)) {
    return CLAUDE_AI_LOCAL_BASE_URL
  }
  return CLAUDE_AI_BASE_URL
}

export function getRemoteSessionUrl(
  sessionId: string,
  ingressUrl?: string,
): string {
  const baseUrl = getClaudeAiBaseUrl(sessionId, ingressUrl)
  return `${baseUrl}/code/${sessionId}`
}
