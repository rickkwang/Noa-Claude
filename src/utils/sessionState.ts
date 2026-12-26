// @ts-nocheck
export type SessionState = 'idle' | 'running' | 'requires_action'

import { isEnvTruthy } from './envUtils.js'
import type { PermissionMode } from './permissions/PermissionMode.js'
import { enqueueSdkEvent } from './sdkEventQueue.js'

type PermissionModeChangedListener = (mode: PermissionMode) => void

let permissionModeListener: PermissionModeChangedListener | null = null

/**
 * Register a listener for permission-mode changes from onChangeAppState.
 * Wired by print.ts to emit an SDK system:status message.
 */
export function setPermissionModeChangedListener(
  cb: PermissionModeChangedListener | null,
): void {
  permissionModeListener = cb
}

let currentState: SessionState = 'idle'

export function getSessionState(): SessionState {
  return currentState
}

export function notifySessionStateChanged(
  state: SessionState,
): void {
  currentState = state

  // Mirror to the SDK event stream. 'idle' fires after heldBackResult flushes.
  // Opt-in until stream consumers ignore this subtype.
  if (isEnvTruthy(process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS)) {
    enqueueSdkEvent({
      type: 'system',
      subtype: 'session_state_changed',
      state,
    })
  }
}

/** Fired by onChangeAppState when toolPermissionContext.mode changes. */
export function notifyPermissionModeChanged(mode: PermissionMode): void {
  permissionModeListener?.(mode)
}
