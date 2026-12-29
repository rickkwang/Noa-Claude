import { getIsNonInteractiveSession, getSystemPromptSectionCache } from '../bootstrap/state.js'
import { getGlobalConfig } from './config.js'
import { getInitialSettings, getSettingsForSource } from './settings/settings.js'

/**
 * Focus view: the transcript shows each turn as the prompt, one summary row
 * for the work in between, and the final response. A `viewMode` setting wins
 * over the `/focus` toggle stored in global config.
 */
export function isFocusViewOn(): boolean {
  const viewMode = getInitialSettings().viewMode
  return viewMode ? viewMode === 'focus' : (getGlobalConfig().briefTranscript ?? false)
}

/** Whether the system prompt tells the model the user only sees final messages. */
export function isFocusModePromptOn(): boolean {
  if (getIsNonInteractiveSession()) {
    return getSettingsForSource('flagSettings')?.viewMode === 'focus'
  }
  return isFocusViewOn()
}

/**
 * What the system prompt already sent says about focus mode, or undefined when
 * none has been built yet. The lean and the full prompt each keep their section
 * as first built; a later toggle is announced by a focus_mode attachment.
 */
export function focusModeInSystemPrompt(lean: boolean): boolean | undefined {
  const section = getSystemPromptSectionCache().get(
    lean ? 'focus_mode:L' : 'focus_mode',
  )
  return section === undefined ? undefined : section !== null
}
