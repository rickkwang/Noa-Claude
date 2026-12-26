// @ts-nocheck
/**
 * Cross-platform terminal clearing with scrollback support.
 * Detects modern terminals that support ESC[3J for clearing scrollback.
 */

import {
  CURSOR_HOME,
  cursorDown,
  ERASE_LINE,
} from './termio/csi.js'
import { LINK_END } from './termio/osc.js'

/**
 * Erase every visible row in place (home, EL + cursor-down per row, home)
 * without touching scrollback — unlike ED2, which iTerm2 handles by pushing
 * the erased page into scrollback. Resets SGR and closes any open OSC 8
 * hyperlink first so BCE cannot paint the cleared rows with a stale style.
 */
export function getEraseRowsInPlaceSequence(rows: number): string {
  return (
    '\x1b[0m' +
    LINK_END +
    CURSOR_HOME +
    (ERASE_LINE + cursorDown(1)).repeat(rows) +
    CURSOR_HOME
  )
}
