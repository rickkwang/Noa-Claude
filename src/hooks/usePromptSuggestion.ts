// @ts-nocheck
import { useCallback } from 'react'
import { useAppState, useSetAppState } from '../state/AppState.js'

type Props = {
  inputValue: string
  isAssistantResponding: boolean
}

export function usePromptSuggestion({
  inputValue,
  isAssistantResponding,
}: Props): {
  suggestion: string | null
  markShown: () => void
  clearSuggestionAfterSubmit: () => void
} {
  const promptSuggestion = useAppState(s => s.promptSuggestion)
  const setAppState = useSetAppState()
  const { text: suggestionText, shownAt } = promptSuggestion

  const suggestion =
    isAssistantResponding || inputValue.length > 0 ? null : suggestionText

  const isValidSuggestion = suggestionText && shownAt > 0

  const resetSuggestion = useCallback(() => {
    setAppState(prev => ({
      ...prev,
      promptSuggestion: {
        text: null,
        shownAt: 0,
      },
    }))
  }, [setAppState])

  const markShown = useCallback(() => {
    // Check shownAt inside setAppState callback to avoid depending on it
    // (depending on shownAt causes infinite loop when this callback is called)
    setAppState(prev => {
      // Only mark shown if not already shown and suggestion exists
      if (prev.promptSuggestion.shownAt !== 0 || !prev.promptSuggestion.text) {
        return prev
      }
      return {
        ...prev,
        promptSuggestion: {
          ...prev.promptSuggestion,
          shownAt: Date.now(),
        },
      }
    })
  }, [setAppState])

  const clearSuggestionAfterSubmit = useCallback(() => {
    if (isValidSuggestion) resetSuggestion()
  }, [isValidSuggestion, resetSuggestion])

  return {
    suggestion,
    markShown,
    clearSuggestionAfterSubmit,
  }
}
