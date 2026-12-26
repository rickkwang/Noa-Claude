// @ts-nocheck
import { useAppState } from '../state/AppState.js'
import {
  getDefaultMainLoopModelSetting,
  getUserSpecifiedModelSetting,
  type ModelName,
  parseUserSpecifiedModel,
} from '../utils/model/model.js'

// The value of the selector is a full model name that can be used directly in
// API calls. Use this over getMainLoopModel() when the component needs to
// update upon a model config change.
export function useMainLoopModel(): ModelName {
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const mainLoopModelForSession = useAppState(s => s.mainLoopModelForSession)
  useAppState(s => s.settings)
  // Auth/provider switches bump authVersion and may rewrite env-backed model
  // settings without touching mainLoopModel fields.
  useAppState(s => s.authVersion)

  const model = parseUserSpecifiedModel(
    mainLoopModelForSession ??
      mainLoopModel ??
      getUserSpecifiedModelSetting() ??
      getDefaultMainLoopModelSetting(),
  )
  return model
}
