/**
 * Minimal test hook for subscription-tier unit tests.
 * Internal Anthropic /mock-limits header mocking has been removed.
 */

import type { SubscriptionType } from '../services/oauth/types.js'

let mockSubscriptionType: SubscriptionType | null = null

export function setMockSubscriptionType(
  subscriptionType: SubscriptionType | null,
): void {
  mockSubscriptionType = subscriptionType
}

export function getMockSubscriptionType(): SubscriptionType | null {
  return process.env.USER_TYPE === 'ant' ? mockSubscriptionType : null
}

export function shouldUseMockSubscription(): boolean {
  return process.env.USER_TYPE === 'ant' && mockSubscriptionType !== null
}

export function shouldProcessMockLimits(): boolean {
  return false
}
