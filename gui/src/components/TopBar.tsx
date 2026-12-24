import type { CSSProperties, ReactNode } from "react"
import { ArrowLeft, ArrowRight, PixelIcon, resolveIconSize, SidebarClosed, SidebarOpen, TitlebarChats, type IconSize } from "../lib/icons"
import { Segmented } from "./settings/controls"

const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties

export const TITLEBAR_ACTION_ICON_SIZE: IconSize = "md"
const TITLEBAR_MODE_ICON_SIZE: IconSize = "sm"

// The left cluster's geometry, shared with App so the sidebar can never be narrower than the cluster plus the mode switch.
/** Mirrors --noa-titlebar-inset in noa.css: window edge to the first control, at zoom 1. */
export const TITLEBAR_INSET = 92
/** Three 28px buttons and the two 8px gaps between them. */
export const TITLEBAR_NAV_WIDTH = 100
/** Forward button to the mode switch, sized so the visible gap matches the ones inside the cluster. */
export const TITLEBAR_MODE_PILL_GAP = 15
/** The mode switch's track: two 24px segments with 2px of padding and a 2px gap. */
const TITLEBAR_MODE_PILL_WIDTH = 54
/** How far the mode switch sits from the sidebar's right edge. */
const TITLEBAR_MODE_PILL_END = 6
export const TITLEBAR_MODE_PILL_ANCHOR = TITLEBAR_MODE_PILL_WIDTH + TITLEBAR_MODE_PILL_END

/** Where a task title starts when the sidebar is closed: just past the nav cluster, at any zoom. */
export const TITLEBAR_CAPTION_START = `calc(var(--noa-titlebar-inset) + ${TITLEBAR_NAV_WIDTH + 12}px)`

export type AppMode = "coding" | "personal"

interface TopBarProps {
  sidebarOpen: boolean
  /** Width the sidebar currently covers; the titlebar stays clear over it so the sidebar runs up behind the traffic lights. */
  sidebarWidth: number
  /** Expanded target width of the sidebar so the mode pill stays anchored and gets clipped/covered on collapse like other sidebar items. */
  sidebarTarget?: number
  /** Width the right column covers; the titlebar stays clear over it so the cards start at the top edge. */
  rightWidth: number
  onToggleSidebar: () => void
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
  /** Switches between Personal Agent and Coding Agent workspaces. */
  appMode: AppMode
  onAppMode: (mode: AppMode) => void
  /** Tab strip shown in the titlebar row, as in Noa. */
  center?: ReactNode
  /** Small status text left of the panel toggle. */
  right?: ReactNode
  /** Switch for the right column's cards, placed before the column toggle. */
  panelMenu?: ReactNode
  resizing?: boolean
}

function CodingModeIcon() {
  const px = resolveIconSize(TITLEBAR_MODE_ICON_SIZE)
  return (
    <svg width={px} height={px} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <PixelIcon name="code" size={TITLEBAR_MODE_ICON_SIZE} box={20} small />
      <path d="M14.18 13.94Q14.004 14.117 13.75 14.117Q13.497 14.117 13.321 13.941Q13.123 13.765 13.123 13.501Q13.123 13.237 13.32 13.06L16.38 10L13.32 6.94Q13.123 6.764 13.123 6.5Q13.123 6.237 13.321 6.06Q13.497 5.883 13.75 5.883Q14.003 5.883 14.18 6.06L17.68 9.56Q17.877 9.736 17.877 10Q17.877 10.263 17.68 10.44ZM9.613 16.107Q9.57 16.349 9.362 16.501Q9.155 16.653 8.893 16.613Q8.651 16.57 8.499 16.362Q8.347 16.155 8.387 15.893L10.387 3.893Q10.43 3.651 10.638 3.499Q10.845 3.347 11.107 3.387Q11.349 3.43 11.501 3.638Q11.653 3.845 11.613 4.107ZM6.68 13.06Q6.877 13.236 6.877 13.5Q6.877 13.763 6.679 13.94Q6.503 14.117 6.25 14.117Q5.997 14.117 5.82 13.94L2.32 10.44Q2.123 10.264 2.123 10Q2.123 9.737 2.32 9.56L5.82 6.06Q5.996 5.883 6.25 5.883Q6.503 5.883 6.679 6.059Q6.877 6.235 6.877 6.499Q6.877 6.763 6.68 6.94L3.62 10Z" />
    </svg>
  )
}

// Noa's TopBar: sidebar toggle at the left edge, panel toggle at the right edge.
export default function TopBar({
  sidebarOpen,
  sidebarWidth,
  sidebarTarget,
  rightWidth,
  onToggleSidebar,
  canBack,
  canForward,
  onBack,
  onForward,
  appMode,
  onAppMode,
  center,
  right,
  panelMenu,
  resizing,
}: TopBarProps) {
  const buttonClass =
    "flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors text-[var(--icon-ink,#52514E)] hover:text-[var(--text-primary,#2D2D2B)] hover:bg-[var(--fill-hover)]"
  const modePill = (
    // A flex wrapper keeps the switch out of a line box, whose extra descent would lift it off the buttons' centre line.
    <div className="flex [&>.noa-segmented]:gap-0.5" style={noDragRegion}>
      <Segmented
        value={appMode}
        options={[
          ["personal", "Personal Agent", <TitlebarChats key="personal" size={TITLEBAR_MODE_ICON_SIZE} />],
          ["coding", "Coding Agent", <CodingModeIcon key="coding" />],
        ]}
        onChange={(next) => onAppMode(next as AppMode)}
      />
    </div>
  )
  return (
    <div
      data-titlebar="true"
      className="h-11 grid grid-cols-[auto_minmax(0,1fr)] items-center shrink-0 font-ui relative z-20"
    >
      {/* Drag band stops at the right column, so the column's tabs and toggle get their clicks. */}
      <div aria-hidden="true" className="absolute inset-y-0 left-0 z-0" style={{ ...dragRegion, right: rightWidth }} />
      <div className="flex min-w-0 items-center justify-start pl-[var(--noa-titlebar-inset)] pr-4">
        <div
          className="noa-titlebar-nav relative z-50 flex min-w-0 items-center gap-related"
          style={{ ...noDragRegion, transform: "translateY(var(--noa-titlebar-lift, 0px))" }}
        >
          <button
            onClick={onToggleSidebar}
            className={buttonClass}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            aria-label="Toggle sidebar"
            aria-pressed={sidebarOpen}
          >
            {sidebarOpen ? <SidebarOpen size={TITLEBAR_ACTION_ICON_SIZE} /> : <SidebarClosed size={TITLEBAR_ACTION_ICON_SIZE} />}
          </button>
          <button
            type="button"
            onClick={onBack}
            disabled={!canBack}
            className={`${buttonClass} disabled:pointer-events-none disabled:opacity-40`}
            title="Back"
            aria-label="Back"
          >
            <ArrowLeft size={TITLEBAR_ACTION_ICON_SIZE} />
          </button>
          <button
            type="button"
            onClick={onForward}
            disabled={!canForward}
            className={`${buttonClass} disabled:pointer-events-none disabled:opacity-40`}
            title="Forward"
            aria-label="Forward"
          >
            <ArrowRight size={TITLEBAR_ACTION_ICON_SIZE} />
          </button>
        </div>
      </div>
      <div
        aria-hidden={!sidebarOpen || undefined}
        className={`noa-titlebar-sidebar pointer-events-none absolute inset-y-0 left-0 z-10 overflow-hidden ${resizing ? "" : "transition-[width] duration-500 ease-in-out"}`}
        style={{ width: sidebarWidth }}
      >
        <div
          className={`absolute inset-y-0 flex items-center ${sidebarOpen ? "pointer-events-auto" : "pointer-events-none"} ${resizing ? "" : "transition-opacity duration-500 ease-in-out"}`}
          style={{
            // The switch rides the sidebar's right end, but never closer to the nav cluster than the cluster's own gaps;
            // the inset term keeps that clearance fixed on screen while the rest of the titlebar scales with zoom.
            left: `max(calc(var(--noa-titlebar-inset) + ${TITLEBAR_NAV_WIDTH + TITLEBAR_MODE_PILL_GAP}px), ${(sidebarTarget ?? sidebarWidth) - TITLEBAR_MODE_PILL_ANCHOR}px)`,
            opacity: sidebarOpen ? 1 : 0,
            transform: "translateY(var(--noa-titlebar-lift, 0px))",
          }}
        >
          {modePill}
        </div>
      </div>
      {/* Only the title itself opts out of dragging; the empty titlebar around it still moves the window. */}
      <div
        className={`noa-titlebar-row absolute inset-y-0 flex min-w-0 items-center justify-start ${resizing ? "" : "transition-[left,right] duration-500 ease-in-out"}`}
        style={{ left: sidebarOpen ? sidebarWidth + 12 : TITLEBAR_CAPTION_START, right: rightWidth + 52 }}
      >
        <div className="noa-titlebar-caption flex min-w-0 items-center" style={noDragRegion}>
          {center}
        </div>
      </div>
      <div className="noa-titlebar-row absolute inset-y-0 flex items-center z-40" style={{ right: 15 }}>
        <div className="relative flex items-center gap-bind" style={noDragRegion}>
          {right && (
            <span className="px-2 font-mono text-caption text-[var(--sidebar-text-muted,#898781)]">{right}</span>
          )}
          {panelMenu}
        </div>
      </div>
    </div>
  )
}
