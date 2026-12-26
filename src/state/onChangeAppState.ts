// @ts-nocheck
import {
  getMainLoopModelOverride,
  getSessionId,
  setMainLoopModelOverride,
} from '../bootstrap/state.js'
import {
  clearApiKeyHelperCache,
  clearAwsCredentialsCache,
  clearGcpCredentialsCache,
} from '../utils/auth.js'
import { getGlobalConfig, saveGlobalConfig } from '../utils/config.js'
import { toError } from '../utils/errors.js'
import { logError } from '../utils/log.js'
import { applyConfigEnvironmentVariables } from '../utils/managedEnv.js'
import { notifyPermissionModeChanged } from '../utils/sessionState.js'
import { updateSettingsForSource } from '../utils/settings/settings.js'
import { setPeerPermissionMode } from '../utils/udsMessaging.js'
import { isDurableGoalChange } from '../utils/goalState.js'
import { cacheGoalState, saveGoalState } from '../utils/sessionStorage.js'
import type { AppState } from './AppStateStore.js'

export function onChangeAppState({
  newState,
  oldState,
}: {
  newState: AppState
  oldState: AppState
}) {
  // Single choke point for permission-mode changes: diffing here reports every
  // setAppState that changes the mode to the SDK status stream (print.ts) and to
  // peers, whichever code path made it.
  const prevMode = oldState.toolPermissionContext.mode
  const newMode = newState.toolPermissionContext.mode
  if (prevMode !== newMode) {
    setPeerPermissionMode(newMode)
    notifyPermissionModeChanged(newMode)
  }

  // Thread goal — same choke-point rationale as permission mode above. The
  // goal is mutated from the /goal command, the evaluator and token
  // accounting; diffing here persists all of them from one place.
  //
  // This exists because the goal was otherwise reconstructed purely by
  // replaying the transcript, and a compact boundary sets parentUuid to null —
  // so resume never saw any pre-compact /goal command and silently dropped the
  // goal on exactly the long-running sessions the feature is for.
  if (newState.goal !== oldState.goal) {
    const sessionId = getSessionId()
    if (sessionId) {
      if (isDurableGoalChange(oldState.goal, newState.goal)) {
        saveGoalState(sessionId as UUID, newState.goal ?? null)
      } else {
        cacheGoalState(newState.goal ?? null)
      }
    }
  }

  // mainLoopModel: remove it from settings / clear runtime override?
  // We intentionally do NOT require a state transition here: if mainLoopModel
  // is already null but bootstrap override is still set (e.g. stale from a
  // prior /model), auth/provider switches must still clear it so banner and
  // runtime resolve against current provider env.
  if (newState.mainLoopModel === null) {
    // Only a switch to Default clears the saved model. Another session that
    // never left Default must not wipe a model this one just saved.
    if (
      oldState.mainLoopModel !== null ||
      getMainLoopModelOverride() !== undefined
    ) {
      updateSettingsForSource('userSettings', { model: undefined })
    }
    if (getMainLoopModelOverride() !== undefined) {
      // Null means "use default model" in AppState, but bootstrap override
      // should be cleared so env/provider-backed model settings can resolve.
      setMainLoopModelOverride(undefined)
    }
  }

  // mainLoopModel: add it to settings?
  if (
    newState.mainLoopModel !== oldState.mainLoopModel &&
    newState.mainLoopModel !== null
  ) {
    updateSettingsForSource('userSettings', { model: newState.mainLoopModel })
    setMainLoopModelOverride(newState.mainLoopModel)
  }

  // expandedView → persist as showExpandedTodos + showSpinnerTree for backwards compat
  if (newState.expandedView !== oldState.expandedView) {
    const showExpandedTodos = newState.expandedView === 'tasks'
    const showSpinnerTree = newState.expandedView === 'teammates'
    if (
      getGlobalConfig().showExpandedTodos !== showExpandedTodos ||
      getGlobalConfig().showSpinnerTree !== showSpinnerTree
    ) {
      saveGlobalConfig(current => ({
        ...current,
        showExpandedTodos,
        showSpinnerTree,
      }))
    }
  }

  // verbose
  if (
    newState.verbose !== oldState.verbose &&
    getGlobalConfig().verbose !== newState.verbose
  ) {
    const verbose = newState.verbose
    saveGlobalConfig(current => ({
      ...current,
      verbose,
    }))
  }

  // settings: clear auth-related caches when settings change
  // This ensures apiKeyHelper and AWS/GCP credential changes take effect immediately
  if (newState.settings !== oldState.settings) {
    try {
      clearApiKeyHelperCache()
      clearAwsCredentialsCache()
      clearGcpCredentialsCache()

      // Re-apply environment variables when settings.env changes
      // This is additive-only: new vars are added, existing may be overwritten, nothing is deleted
      if (newState.settings.env !== oldState.settings.env) {
        applyConfigEnvironmentVariables()
      }
    } catch (error) {
      logError(toError(error))
    }
  }
}
