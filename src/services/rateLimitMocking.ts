/**
 * Rate limit header facade.
 * Internal /mock-limits mocking has been removed.
 */

import type { APIError } from '@anthropic-ai/sdk'
import { shouldProcessMockLimits } from './mockRateLimits.js'

export function processRateLimitHeaders(
  headers: globalThis.Headers,
): globalThis.Headers {
  return headers
}

export function shouldProcessRateLimits(isSubscriber: boolean): boolean {
  return isSubscriber
}

export function checkMockRateLimitError(
  _currentModel: string,
  _isFastModeActive?: boolean,
): APIError | null {
  return null
}

export function isMockRateLimitError(_error: APIError): boolean {
  return false
}

export { shouldProcessMockLimits }
