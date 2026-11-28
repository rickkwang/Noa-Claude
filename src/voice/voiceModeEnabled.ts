import { feature } from 'bun:bundle'
import { isVoiceSTTAvailable } from '../services/voiceSTT.js'

/**
 * Compile-time voice feature gate.
 */
export function isVoiceGrowthBookEnabled(): boolean {
  return feature('VOICE_MODE') ? true : false
}

/**
 * True when Noa has a usable speech-to-text backend (OpenAI-compatible API
 * or local Whisper CLI).
 */
export function hasVoiceAuth(): boolean {
  return isVoiceSTTAvailable()
}

/**
 * Full runtime check for voice mode availability.
 */
export function isVoiceModeEnabled(): boolean {
  return feature('VOICE_MODE') ? isVoiceSTTAvailable() : false
}
