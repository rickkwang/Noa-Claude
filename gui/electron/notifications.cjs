// Desktop notifications for Noa's runs. The main process polls the bridge's run list, so tasks that
// finish or wait for input while another task is on screen still notify.
const { Notification, app, shell } = require('electron')
const { execFile } = require('child_process')
const { diffRuns, diffBriefings } = require('./runNotices.cjs')

const NAMED_SOUNDS = new Set(['Basso', 'Glass', 'Ping', 'Pop', 'Purr', 'Tink'])
const POLL_MS = 1000
const BRIEFING_POLL_EVERY = 5

const COPY = {
  turn: ['Task finished', 'turnMode'],
  failed: ['Task failed', 'turnMode'],
  briefing: ['New briefing', 'turnMode'],
  permission: ['Approval needed', 'permissions'],
  question: ['Question for you', 'questions'],
  elicitation: ['Input requested', 'questions'],
}

function createNotifier({ listRuns, listBriefings, getPersonalCwd, getWindow, isQuietHours, onBusyChange }) {
  let settings = {
    turnMode: 'unfocused',
    sound: 'default',
    permissions: true,
    questions: true,
    dot: true,
    bounce: false,
  }
  let previous = null
  let previousBriefings = null
  let briefingPollTick = 0
  let consecutivePollFailures = 0
  let timer = null
  let polling = false
  let previewProcess = null

  function announce(notice) {
    // Wait kinds without copy (e.g. 'other') are not announced; throwing here would drop the rest of the poll.
    if (!COPY[notice.kind]) return
    const [title, setting] = COPY[notice.kind]
    const win = getWindow()
    const focused = !!win && !win.isDestroyed() && win.isFocused()
    if (!focused && isQuietHours?.(notice)) return
    if (setting === 'turnMode') {
      if (settings.turnMode === 'off' || (settings.turnMode === 'unfocused' && focused)) return
    } else if (!settings[setting]) return

    if (Notification.isSupported()) {
      const notification = new Notification({
        title: 'Noa',
        subtitle: notice.body ? (notice.title || title) : title,
        body: notice.body || notice.title || 'New task',
        silent: settings.sound === 'none',
        ...(NAMED_SOUNDS.has(settings.sound) ? { sound: settings.sound } : {}),
      })
      notification.on('click', () => {
        const target = getWindow()
        if (target && !target.isDestroyed()) {
          target.show()
          target.focus()
        }
      })
      notification.show()
    }
    if (settings.dot && !focused && process.platform === 'darwin') app.dock?.setBadge('•')
    if (settings.bounce && !focused && process.platform === 'darwin' && setting !== 'turnMode') {
      app.dock?.bounce('informational')
    }
  }

  function clearBadge() {
    if (process.platform === 'darwin') app.dock?.setBadge('')
  }

  async function poll() {
    if (polling) return
    polling = true
    try {
      const runs = await listRuns()
      consecutivePollFailures = 0
      onBusyChange?.(Array.isArray(runs) && runs.some((r) => r && r.busy === true))
      const { next, notices } = diffRuns(previous, runs)
      previous = next
      for (const notice of notices) announce(notice)
      if (listBriefings && (previousBriefings === null || ++briefingPollTick >= BRIEFING_POLL_EVERY)) {
        briefingPollTick = 0
        try {
          const briefings = await listBriefings()
          const res = diffBriefings(previousBriefings, briefings, getPersonalCwd?.())
          previousBriefings = res.next
          for (const notice of res.notices) announce(notice)
        } catch {
          // Briefings poll failure must not disturb run polling.
        }
      }
    } catch {
      // The bridge is restarting or unreachable; release sleep prevention after repeated failures.
      if (++consecutivePollFailures >= 5) onBusyChange?.(false)
    } finally {
      polling = false
    }
  }

  return {
    configure(next) {
      const valid = (value, allowed) => (allowed.includes(value) ? value : undefined)
      settings = {
        turnMode: valid(next?.turnMode, ['off', 'unfocused', 'always']) ?? settings.turnMode,
        sound: valid(next?.sound, ['default', 'classic', 'none', ...NAMED_SOUNDS]) ?? settings.sound,
        permissions: typeof next?.permissions === 'boolean' ? next.permissions : settings.permissions,
        questions: typeof next?.questions === 'boolean' ? next.questions : settings.questions,
        dot: typeof next?.dot === 'boolean' ? next.dot : settings.dot,
        bounce: typeof next?.bounce === 'boolean' ? next.bounce : settings.bounce,
      }
      if (!settings.dot) clearBadge()
    },
    previewSound(sound) {
      if (sound === 'none' || !['default', 'classic', ...NAMED_SOUNDS].includes(sound)) return
      if (previewProcess) {
        previewProcess.kill()
        previewProcess = null
      }
      if (process.platform === 'darwin' && NAMED_SOUNDS.has(sound)) {
        const child = execFile('/usr/bin/afplay', ['/System/Library/Sounds/' + sound + '.aiff'], () => {
          if (previewProcess === child) previewProcess = null
        })
        previewProcess = child
      } else {
        shell.beep()
      }
    },
    start() {
      if (timer) return
      timer = setInterval(poll, POLL_MS)
    },
    clearBadge,
  }
}

module.exports = { createNotifier }
