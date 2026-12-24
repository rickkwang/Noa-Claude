import { useEffect, useRef, useState } from "react"
import type { AppSettings } from "../../types"
import type { AccountInfo } from "../../agent/protocol"
import { ChevronDown } from "../../lib/icons"
import { getCachedFontFamilies, loadFontFamilies } from "../../lib/localFonts"
import { previewStreamSound } from "../../lib/streamSound"
import { PopupMenu, anchorBelow, type PopupMenuAnchor } from "../PopupMenu"
import { actionButton, Row, Section, Segmented, Select, Slider, TextField, Toggle } from "./controls"

function providerDisplayName(provider: string): string {
  const labels: Record<string, string> = {
    firstParty: "Anthropic",
    openaiCompatible: "OpenAI-compatible",
    bedrock: "Amazon Bedrock",
    vertex: "Google Vertex",
    foundry: "Microsoft Foundry",
  }
  return labels[provider] ?? provider
}

export function GeneralPage({
  settings,
  account,
  onChange,
  onSignIn,
}: {
  settings: AppSettings
  account?: AccountInfo
  onChange: (settings: AppSettings) => void
  onSignIn: () => void
}) {
  const [monoFonts, setMonoFonts] = useState<string[]>(() =>
    (getCachedFontFamilies() ?? []).filter((f) => f.monospaced).map((f) => f.family),
  )
  const [fontMenu, setFontMenu] = useState<PopupMenuAnchor>()
  const fontPickerRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (getCachedFontFamilies()) return
    let cancelled = false
    loadFontFamilies()
      .then((families) => {
        if (!cancelled) setMonoFonts(families.filter((f) => f.monospaced).map((f) => f.family))
      })
      .catch(() => { if (!cancelled) setMonoFonts([]) })
    return () => { cancelled = true }
  }, [])
  const providerLabel = account?.apiProvider ? providerDisplayName(account.apiProvider) : undefined
  const sound = settings.composer.streamSound
  const setSound = (next: Partial<typeof sound>) =>
    onChange({ ...settings, composer: { ...settings.composer, streamSound: { ...sound, ...next } } })
  const notificationsDisabled =
    settings.notifications.turnMode === "off" &&
    !settings.notifications.permissions &&
    !settings.notifications.questions
  const previewNotificationSound = window.noaDesktop?.notifications?.previewSound
  const signInLabel = account?.email
    ? "Sign in again"
    : providerLabel && account?.apiProvider !== "firstParty"
      ? "Sign in to Anthropic"
      : "Sign in"

  return (
    <>
      <Section title="Account">
        <Row
          label={account?.email ?? providerLabel ?? "Noa account"}
          description={
            account?.email
              ? account.organization ?? "Anthropic account"
              : providerLabel
                ? `Connected through ${providerLabel}`
                : "Sign in to use Anthropic through this desktop session."
          }
        >
          <button type="button" onClick={onSignIn} className={actionButton}>
            {signInLabel}
          </button>
        </Row>
      </Section>
      <Section title="Chat">
        <Row label="Follow-up behavior" description="For messages sent during a run.">
          <Segmented
            value={settings.composer.followUpMode}
            options={[
              ["queue", "Queue"],
              ["steer", "Steer"],
            ]}
            onChange={(value) =>
              onChange({
                ...settings,
                composer: { ...settings.composer, followUpMode: value as AppSettings["composer"]["followUpMode"] },
              })
            }
          />
        </Row>
        <Row label="Streaming sound">
          <Toggle label="Streaming sound" checked={sound.enabled} onChange={(enabled) => setSound({ enabled })} />
        </Row>
        {sound.enabled && (
          <Row label="Sound preset">
            <div className="flex items-center gap-related">
              <button type="button" className={actionButton} onClick={() => previewStreamSound()}>Preview</button>
              <Segmented
                value={sound.preset}
                options={[["classic", "Classic"], ["ethereal", "Ethereal"]]}
                onChange={(preset) => setSound({ preset: preset as typeof sound.preset })}
              />
            </div>
          </Row>
        )}
        {sound.enabled && (
          <Row label="Sound volume">
            <Slider value={sound.volume} label="Sound volume" onChange={(volume) => setSound({ volume })} />
          </Row>
        )}
      </Section>
      <Section title="Terminal">
        <Row label="Default terminal location">
          <Select
            value={settings.terminal.defaultLocation}
            options={[
              ["bottom", "Bottom"],
              ["right", "Right"],
            ]}
            onChange={(value) =>
              onChange({ ...settings, terminal: { ...settings.terminal, defaultLocation: value as AppSettings["terminal"]["defaultLocation"] } })
            }
          />
        </Row>
        <Row label="Terminal font" description="Blank uses the code font.">
          <div className="flex shrink-0 items-center gap-related">
            <TextField
              value={settings.terminal.fontFamily}
              placeholder="Code font"
              label="Terminal font"
              onChange={(fontFamily) => onChange({ ...settings, terminal: { ...settings.terminal, fontFamily } })}
            />
            {monoFonts.length > 0 && (
              <>
                <button
                  ref={fontPickerRef}
                  type="button"
                  aria-label="Pick installed terminal font"
                  title="Pick installed font"
                  aria-haspopup="menu"
                  aria-expanded={Boolean(fontMenu)}
                  onClick={() => {
                    if (fontMenu) setFontMenu(undefined)
                    else if (fontPickerRef.current) setFontMenu(anchorBelow(fontPickerRef.current))
                  }}
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--sidebar-text-muted)] transition-colors hover:bg-[var(--settings-fill-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/35"
                >
                  <ChevronDown size="sm" />
                </button>
                {fontMenu && (
                  <PopupMenu
                    anchor={fontMenu}
                    trigger={fontPickerRef.current}
                    label="Pick installed terminal font"
                    scrollable
                    searchable
                    searchPlaceholder="Search monospace fonts…"
                    minWidth={220}
                    onClose={() => setFontMenu(undefined)}
                    entries={[
                      {
                        key: "",
                        label: "Use code font",
                        checked: settings.terminal.fontFamily === "",
                        onSelect: () => onChange({ ...settings, terminal: { ...settings.terminal, fontFamily: "" } }),
                      },
                      ...monoFonts.map((family) => ({
                        key: family,
                        label: family,
                        checked: settings.terminal.fontFamily === family,
                        onSelect: () => onChange({ ...settings, terminal: { ...settings.terminal, fontFamily: family } }),
                      })),
                    ]}
                  />
                )}
              </>
            )}
          </div>
        </Row>
      </Section>
      <Section title="Notifications">
        <Row label="Turn notifications">
          <Select
            value={settings.notifications.turnMode}
            label="Turn notifications"
            options={[
              ["off", "Off"],
              ["unfocused", "When Noa is in the background"],
              ["always", "Always"],
            ]}
            onChange={(value) =>
              onChange({
                ...settings,
                notifications: { ...settings.notifications, turnMode: value as AppSettings["notifications"]["turnMode"] },
              })
            }
          />
        </Row>
        <Row
          label="Notification sound"
          description={notificationsDisabled ? "Desktop notifications are off." : undefined}
        >
          <div className="flex shrink-0 items-center gap-related">
            {previewNotificationSound && (
              <button
                type="button"
                disabled={settings.notifications.sound === "none"}
                className={actionButton}
                onClick={() => void previewNotificationSound(settings.notifications.sound)}
              >
                Preview
              </button>
            )}
            <Select
              value={settings.notifications.sound}
              label="Notification sound"
              options={[
                ["default", "Default"],
                ["classic", "Classic"],
                ["none", "None"],
                ["Basso", "Basso"],
                ["Glass", "Glass"],
                ["Ping", "Ping"],
                ["Pop", "Pop"],
                ["Purr", "Purr"],
                ["Tink", "Tink"],
              ]}
              onChange={(sound) => onChange({ ...settings, notifications: { ...settings.notifications, sound } })}
            />
          </div>
        </Row>
        <Row label="Permission requests">
          <Toggle
            label="Permission requests"
            checked={settings.notifications.permissions}
            onChange={(permissions) => onChange({ ...settings, notifications: { ...settings.notifications, permissions } })}
          />
        </Row>
        <Row label="Questions" description="Includes requests from MCP servers.">
          <Toggle
            label="Questions"
            checked={settings.notifications.questions}
            onChange={(questions) => onChange({ ...settings, notifications: { ...settings.notifications, questions } })}
          />
        </Row>
        <Row label="Dock badge" description="For unread notifications.">
          <Toggle
            label="Dock badge"
            checked={settings.notifications.dot}
            onChange={(dot) => onChange({ ...settings, notifications: { ...settings.notifications, dot } })}
          />
        </Row>
      </Section>
    </>
  )
}
