import { useEffect, useRef, useState } from "react"
import { MEMORY_GC_TASK_ID, PROACTIVE_TASK_ID, fetchQuietHours, fetchSchedules, scheduleAction, updateQuietHours, type QuietHoursState } from "../../api"
import type { AppSettings } from "../../types"
import { useIsDark } from "../../hooks/useIsDark"
import { Check } from "../../lib/icons"
import { PERSONAL_BUBBLE_PRESETS, findPersonalBubblePreset } from "../../lib/personalBubbles"
import { defaultSettings } from "../../theme/settings"
import { AvatarSection } from "./AvatarSection"
import { Row, Section, Toggle, dangerButton } from "./controls"

// Keep the last fetched server state across Settings opens so reopening paints immediately while refreshing.
let cachedProactive: boolean | undefined
let cachedMemoryGc: boolean | undefined
let cachedQuietHours: QuietHoursState | undefined

export function PersonalPage({
  settings,
  onChange,
}: {
  settings: AppSettings
  onChange: (settings: AppSettings) => void
}) {
  const isDark = useIsDark(settings.appearance.theme)
  const personal = settings.personal ?? defaultSettings.personal
  const activePreset = findPersonalBubblePreset(personal.bubblePreset)
  const isDefault =
    activePreset.id === defaultSettings.personal.bubblePreset &&
    personal.bubbleTail === defaultSettings.personal.bubbleTail

  // Unset until the scheduled tasks load; on when the built-in check-in exists and is enabled.
  const [proactive, setProactive] = useState<boolean | undefined>(() => cachedProactive)
  const [proactiveError, setProactiveError] = useState<string>()
  const [memoryGc, setMemoryGc] = useState<boolean | undefined>(() => cachedMemoryGc)
  const [memoryGcError, setMemoryGcError] = useState<string>()
  const [quietHours, setQuietHours] = useState<QuietHoursState | undefined>(() => cachedQuietHours)
  const [quietNote, setQuietNote] = useState<string>()
  // Guard against an older initial GET overwriting a newer user toggle/save.
  const proactiveSeq = useRef(0)
  const memoryGcSeq = useRef(0)
  const quietSeq = useRef(0)
  useEffect(() => {
    let cancelled = false
    const pSeq = ++proactiveSeq.current
    const mSeq = ++memoryGcSeq.current
    const qSeq = ++quietSeq.current
    fetchSchedules().then(
      (tasks) => {
        if (proactiveSeq.current === pSeq) {
          const enabled = !!tasks.find((t) => t.id === PROACTIVE_TASK_ID)?.enabled
          cachedProactive = enabled
          if (!cancelled) setProactive(enabled)
        }
        if (memoryGcSeq.current === mSeq) {
          const gcEnabled = !!tasks.find((t) => t.id === MEMORY_GC_TASK_ID)?.enabled
          cachedMemoryGc = gcEnabled
          if (!cancelled) setMemoryGc(gcEnabled)
        }
      },
      () => {
        if (!cancelled && proactiveSeq.current === pSeq) setProactive(false)
        if (!cancelled && memoryGcSeq.current === mSeq) setMemoryGc(false)
      },
    )
    fetchQuietHours().then(
      (state) => {
        if (quietSeq.current !== qSeq) return
        cachedQuietHours = state
        if (!cancelled) setQuietHours(state)
      },
      () => { if (!cancelled && quietSeq.current === qSeq) setQuietHours({ enabled: false, start: "22:00", end: "08:00", active: false }) },
    )
    return () => { cancelled = true }
  }, [])
  const toggleProactive = (enabled: boolean) => {
    const seq = ++proactiveSeq.current
    setProactiveError(undefined)
    scheduleAction({ action: "proactive", enabled }).then(
      (tasks) => {
        if (proactiveSeq.current !== seq) return
        const next = !!tasks.find((t) => t.id === PROACTIVE_TASK_ID)?.enabled
        cachedProactive = next
        setProactive(next)
      },
      (error: Error) => { if (proactiveSeq.current === seq) setProactiveError(error.message) },
    )
  }
  const toggleMemoryGc = (enabled: boolean) => {
    const seq = ++memoryGcSeq.current
    setMemoryGcError(undefined)
    scheduleAction({ action: "memoryGc", enabled }).then(
      (tasks) => {
        if (memoryGcSeq.current !== seq) return
        const next = !!tasks.find((t) => t.id === MEMORY_GC_TASK_ID)?.enabled
        cachedMemoryGc = next
        setMemoryGc(next)
      },
      (error: Error) => { if (memoryGcSeq.current === seq) setMemoryGcError(error.message) },
    )
  }

  const saveQuietHours = (next: { enabled: boolean; start: string; end: string }, note?: string) => {
    const seq = ++quietSeq.current
    const previous = quietHours
    setQuietNote(note)
    setQuietHours((prev) => (prev ? { ...prev, ...next } : { ...next, active: false }))
    updateQuietHours(next).then(
      (saved) => {
        if (quietSeq.current !== seq) return
        cachedQuietHours = saved
        setQuietHours(saved)
      },
      (error: Error) => {
        if (quietSeq.current !== seq) return
        if (previous) setQuietHours(previous)
        setQuietNote(error.message)
      },
    )
  }

  const changeQuietTime = (field: "start" | "end", value: string) => {
    if (!quietHours || !/^\d{2}:\d{2}$/.test(value)) return
    const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
    const toClock = (m: number) => {
      const norm = ((m % 1440) + 1440) % 1440
      return `${String(Math.floor(norm / 60)).padStart(2, "0")}:${String(norm % 60).padStart(2, "0")}`
    }
    let start = field === "start" ? value : quietHours.start
    let end = field === "end" ? value : quietHours.end
    const dur = (toMin(end) - toMin(start) + 1440) % 1440
    let note: string | undefined
    if (dur < 60 || dur > 21 * 60) {
      const clamped = dur < 60 ? 60 : 21 * 60
      if (field === "start") {
        end = toClock(toMin(start) + clamped)
        note = "Quiet hours can be 1 to 21 hours long, so the end time moved too."
      } else {
        start = toClock(toMin(end) - clamped)
        note = "Quiet hours can be 1 to 21 hours long, so the start time moved too."
      }
    }
    saveQuietHours({ enabled: quietHours.enabled, start, end }, note)
  }

  const update = (patch: Partial<AppSettings["personal"]>) =>
    onChange({ ...settings, personal: { ...personal, ...patch } })

  return (
    <>
      <Section title="Chat bubbles">
        <div
          data-personal-chat=""
          aria-label="Personal chat bubble preview"
          className="flex flex-col gap-related bg-[var(--surface-page,#F9F9F7)] px-4 py-4"
        >
          <div className="flex justify-start">
            <div className="noa-personal-received text-[length:var(--font-text-md-size)] leading-[calc(var(--font-text-md-size)+6px)]">
              Morning! Want a quick summary of today&apos;s schedule?
            </div>
          </div>
          <div className="flex justify-end">
            <div className="noa-user-message-bubble relative text-[length:var(--font-text-md-size)] leading-[calc(var(--font-text-md-size)+6px)]">
              Yes please — highlight anything I should prepare for first.
            </div>
          </div>
          <div className="flex justify-start">
            <div className="noa-personal-received text-[length:var(--font-text-md-size)] leading-[calc(var(--font-text-md-size)+6px)]">
              Got it, putting that together now.
            </div>
          </div>
        </div>

        <div data-settings-label="Bubble color" className="noa-bubble-palette flex flex-col gap-related px-4 py-3">
          <span className="text-chat-sm leading-[18px] font-medium">Bubble color</span>
          <div role="radiogroup" aria-label="Bubble color" className="noa-bubble-palette-grid">
            {PERSONAL_BUBBLE_PRESETS.map((preset) => {
              const selected = preset.id === activePreset.id
              const palette = isDark ? preset.dark : preset.light
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  title={preset.label}
                  aria-checked={selected}
                  onClick={() => update({ bubblePreset: preset.id })}
                  className={`noa-bubble-palette-option inline-flex h-8 min-w-0 cursor-pointer items-center rounded-full border text-chat-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/35 ${
                    selected
                      ? "border-[var(--text-primary)] bg-[var(--settings-fill-active)] font-medium text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--settings-fill-hover)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="noa-bubble-palette-swatch flex shrink-0 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                    style={{ background: palette.fill, color: palette.text }}
                  >
                    {selected && <Check size="xs" />}
                  </span>
                  <span className="truncate">{preset.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <Row label="Bubble tail">
          <Toggle
            label="Bubble tail"
            checked={personal.bubbleTail}
            onChange={(bubbleTail) => update({ bubbleTail })}
          />
        </Row>
      </Section>

      <Section title="Proactive">
        <Row
          label="Proactive check-ins"
          description={proactiveError ?? "While Noa is open, checks flag important updates in Briefings. What they read, including memory, chats, mail and messages, goes to your Personal model. Manage in Schedule."}
        >
          {proactive !== undefined && <Toggle label="Proactive check-ins" checked={proactive} onChange={toggleProactive} />}
        </Row>
        <Row
          label="Weekly memory cleanup"
          description={memoryGcError ?? "Every Sunday, prunes expired or resolved memories, fixes contradictions, and posts a brief change summary in Briefings. Manage in Schedule."}
        >
          {memoryGc !== undefined && <Toggle label="Weekly memory cleanup" checked={memoryGc} onChange={toggleMemoryGc} />}
        </Row>
        <Row
          label="Quiet hours"
          description={
            quietNote ??
            (quietHours?.active
              ? `Automatic runs and scheduled Briefings resume at ${quietHours.end}. Run now still works, but its Briefing waits.`
              : "Pauses automatic runs and their notifications. Run now still works, but its Briefing waits.")
          }
        >
          {quietHours !== undefined && (
            <Toggle
              label="Quiet hours"
              checked={quietHours.enabled}
              onChange={(enabled) => saveQuietHours({ enabled, start: quietHours.start, end: quietHours.end })}
            />
          )}
        </Row>
        {quietHours?.enabled && (
          <div data-settings-label="Quiet hours schedule" className="flex flex-wrap items-center justify-between gap-stack px-4 py-3">
            <span className="text-caption text-[var(--sidebar-text-muted)]">Local time window (1–21 hours)</span>
            <div className="flex items-center gap-related text-chat-sm">
              <label className="flex items-center gap-related text-[var(--sidebar-text-muted)]">
                <span>From</span>
                <input
                  type="time"
                  aria-label="Quiet hours start"
                  value={quietHours.start}
                  onChange={(e) => changeQuietTime("start", e.target.value)}
                  className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2 text-chat-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-color)]"
                />
              </label>
              <span className="text-[var(--sidebar-text-muted)]">to</span>
              <label className="flex items-center gap-related text-[var(--sidebar-text-muted)]">
                <input
                  type="time"
                  aria-label="Quiet hours end"
                  value={quietHours.end}
                  onChange={(e) => changeQuietTime("end", e.target.value)}
                  className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2 text-chat-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-color)]"
                />
              </label>
            </div>
          </div>
        )}
      </Section>

      <AvatarSection darkTheme={isDark} />

      <div data-settings-label="Reset Personal Agent settings" className="flex items-center justify-between gap-stack px-4">
        <div className="flex flex-col gap-0">
          <span className="text-chat-sm leading-[18px] font-medium">Reset Personal Agent settings</span>
          <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">Resets bubble color and tail only.</span>
        </div>
        <button
          type="button"
          disabled={isDefault}
          className={dangerButton}
          onClick={() => onChange({ ...settings, personal: { ...defaultSettings.personal } })}
        >
          Reset to default
        </button>
      </div>
    </>
  )
}
