import type { CSSProperties, ReactNode } from "react"
import { ArrowLeft, ArrowRight, SidebarClosed, SidebarOpen } from "../lib/icons"
import { Segmented } from "./settings/controls"

const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties

export type AppMode = "coding" | "personal"

interface TopBarProps {
  sidebarOpen: boolean
  /** Width the sidebar currently covers; the titlebar stays clear over it so the sidebar runs up behind the traffic lights. */
  sidebarWidth: number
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

function PersonalModeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 9.25a4.75 4.75 0 1 0-8.6 2.8L4 14.75l2.8-.85a4.7 4.7 0 0 0 1.95.42" />
      <path d="M11.2 15.8a3.8 3.8 0 0 0 2.05.6l2.25.65-.65-2.15a3.8 3.8 0 1 0-3.65.9Z" />
    </svg>
  )
}

function CodingModeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m7 6.5-3.5 3.5L7 13.5" />
      <path d="m13 6.5 3.5 3.5-3.5 3.5" />
      <path d="m11.2 5.2-2.4 9.6" />
    </svg>
  )
}

// Noa's TopBar: sidebar toggle at the left edge, panel toggle at the right edge.
export default function TopBar({
  sidebarOpen,
  sidebarWidth,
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
    "flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors text-[var(--icon-ink,#52514E)] hover:text-[var(--text-primary,#2D2D2B)] hover:bg-[var(--fill-hover)]"
  const modePill = (
    <div style={noDragRegion}>
      <Segmented
        value={appMode}
        options={[
          ["personal", "Personal Agent", <PersonalModeIcon key="personal" />],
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
          className="relative z-50 flex min-w-0 items-center gap-1"
          style={{ ...noDragRegion, transform: "translateY(var(--noa-titlebar-lift, 0px))" }}
        >
          <button
            onClick={onToggleSidebar}
            className={buttonClass}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            aria-label="Toggle sidebar"
            aria-pressed={sidebarOpen}
          >
            {sidebarOpen ? <SidebarOpen size={16} /> : <SidebarClosed size={16} />}
          </button>
          <button
            type="button"
            onClick={onBack}
            disabled={!canBack}
            className={`${buttonClass} disabled:pointer-events-none disabled:opacity-40`}
            title="Back"
            aria-label="Back"
          >
            <ArrowLeft size={16} />
          </button>
          <button
            type="button"
            onClick={onForward}
            disabled={!canForward}
            className={`${buttonClass} disabled:pointer-events-none disabled:opacity-40`}
            title="Forward"
            aria-label="Forward"
          >
            <ArrowRight size={16} />
          </button>
          {!sidebarOpen && <div className="ml-1.5">{modePill}</div>}
        </div>
      </div>
      {sidebarOpen && (
        <div
          className={`absolute inset-y-0 z-50 flex items-center ${resizing ? "" : "transition-[left] duration-500 ease-in-out"}`}
          style={{
            left: Math.max(156, sidebarWidth - 70),
            transform: "translateY(var(--noa-titlebar-lift, 0px))",
          }}
        >
          {modePill}
        </div>
      )}
      {/* Only the title itself opts out of dragging; the empty titlebar around it still moves the window. */}
      <div
        className={`absolute inset-y-0 flex min-w-0 items-center justify-start px-2 ${resizing ? "" : "transition-[left,right] duration-500 ease-in-out"}`}
        style={{ left: sidebarOpen ? sidebarWidth + 12 : 236, right: rightWidth + 52 }}
      >
        <div className="flex min-w-0 items-center" style={noDragRegion}>
          {center}
        </div>
      </div>
      <div className="absolute inset-y-0 flex items-center z-40" style={{ right: 15 }}>
        <div className="relative flex items-center gap-0.5" style={noDragRegion}>
          {right && (
            <span className="px-2 font-mono text-caption text-[var(--sidebar-text-muted,#898781)]">{right}</span>
          )}
          {panelMenu}
        </div>
      </div>
    </div>
  )
}
