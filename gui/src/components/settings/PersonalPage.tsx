import { useEffect, useState } from "react"
import { PROACTIVE_TASK_ID, fetchSchedules, scheduleAction } from "../../api"
import type { AppSettings } from "../../types"
import { useIsDark } from "../../hooks/useIsDark"
import { Check } from "../../lib/icons"
import { PERSONAL_BUBBLE_PRESETS, findPersonalBubblePreset } from "../../lib/personalBubbles"
import { defaultSettings } from "../../theme/settings"
import { AvatarSection } from "./AvatarSection"
import { Row, Section, Toggle, dangerButton } from "./controls"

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
  const [proactive, setProactive] = useState<boolean>()
  const [proactiveError, setProactiveError] = useState<string>()
  useEffect(() => {
    fetchSchedules().then((tasks) => setProactive(!!tasks.find((t) => t.id === PROACTIVE_TASK_ID)?.enabled), () => setProactive(false))
  }, [])
  const toggleProactive = (enabled: boolean) => {
    setProactiveError(undefined)
    scheduleAction({ action: "proactive", enabled }).then(
      (tasks) => setProactive(!!tasks.find((t) => t.id === PROACTIVE_TASK_ID)?.enabled),
      (error: Error) => setProactiveError(error.message),
    )
  }

  const update = (patch: Partial<AppSettings["personal"]>) =>
    onChange({ ...settings, personal: { ...personal, ...patch } })

  return (
    <>
      <Section title="Chat bubbles">
        <div
          data-personal-chat=""
          aria-label="Personal chat bubble preview"
          className="flex flex-col gap-2 bg-[var(--surface-page,#F9F9F7)] px-5 py-4"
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

        <div data-settings-label="Bubble color" className="flex flex-col gap-3 px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-chat-sm leading-[18px] font-medium">Bubble color</span>
            <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">
              Color for your sent messages in Personal Agent chats. Adapts automatically between light and dark mode.
            </span>
          </div>
          <div role="radiogroup" aria-label="Bubble color" className="flex flex-wrap gap-2">
            {PERSONAL_BUBBLE_PRESETS.map((preset) => {
              const selected = preset.id === activePreset.id
              const palette = isDark ? preset.dark : preset.light
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => update({ bubblePreset: preset.id })}
                  className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-2.5 pr-3 text-chat-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/35 ${
                    selected
                      ? "border-[var(--text-primary)] bg-[var(--settings-fill-active)] font-medium text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--settings-fill-hover)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                    style={{ background: palette.fill, color: palette.text }}
                  >
                    {selected && <Check size={10} />}
                  </span>
                  <span>{preset.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <Row
          label="Bubble tail"
          description="Show a subtle corner tail on sent messages."
        >
          <Toggle
            checked={personal.bubbleTail}
            onChange={(bubbleTail) => update({ bubbleTail })}
          />
        </Row>
      </Section>

      <Section title="Proactive">
        <Row
          label="Proactive check-ins"
          description={proactiveError ?? "At 9, 12, 15, 18 and 21 while Noa is running, Personal looks over your memory, recent chats and connected apps, and messages you in Briefings only when something needs you. Each check-in is a full agent run that sends what it reads, including mail and messages, to your Personal model. See and edit it under Schedule in your agent's profile."}
        >
          {proactive !== undefined && <Toggle label="Proactive check-ins" checked={proactive} onChange={toggleProactive} />}
        </Row>
      </Section>

      <AvatarSection darkTheme={isDark} />

      <div data-settings-label="Reset Personal Agent settings" className="flex items-center justify-between gap-4 px-1">
        <div className="flex flex-col gap-0.5">
          <span className="text-chat-sm leading-[18px] font-medium">Reset Personal Agent settings</span>
          <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">Restore the default bubble color and style.</span>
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
