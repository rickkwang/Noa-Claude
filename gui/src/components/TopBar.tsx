import type { CSSProperties, ReactNode } from "react"
import { ArrowLeft, ArrowRight, PixelIcon, SidebarClosed, SidebarOpen } from "../lib/icons"
import { Segmented } from "./settings/controls"

const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties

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

function PersonalModeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <PixelIcon name="pane-side-chat" size={15} box={20} small />
      <path d="M7.999 1.883Q9.27 1.883 10.381 2.358Q11.491 2.832 12.329 3.669Q13.168 4.507 13.642 5.617Q14.117 6.727 14.117 7.999Q14.117 9.27 13.642 10.381Q13.168 11.491 12.33 12.329Q11.492 13.168 10.382 13.642Q9.272 14.117 8 14.117H2.5Q2.215 14.117 2.05 13.94Q1.885 13.764 1.874 13.51Q1.863 13.257 2.06 13.06L3.68 11.46Q3.487 11.636 3.487 11.89Q3.487 12.143 3.68 12.32Q2.832 11.493 2.358 10.383Q1.883 9.273 1.883 8.001Q1.883 6.73 2.358 5.619Q2.832 4.509 3.669 3.671Q4.507 2.832 5.617 2.358Q6.727 1.883 7.999 1.883ZM7.999 3.117Q6.99 3.117 6.101 3.492Q5.211 3.868 4.54 4.541Q3.868 5.213 3.492 6.103Q3.117 6.993 3.117 8.001Q3.117 9.01 3.502 9.899Q3.888 10.788 4.54 11.46Q4.737 11.636 4.737 11.89Q4.737 12.143 4.54 12.32L2.94 13.94Q3.133 13.743 3.123 13.492Q3.113 13.24 2.949 13.062Q2.785 12.883 2.5 12.883H8Q9.008 12.883 9.898 12.508Q10.788 12.132 11.46 11.459Q12.132 10.787 12.508 9.897Q12.883 9.007 12.883 7.999Q12.883 6.99 12.508 6.101Q12.132 5.211 11.459 4.54Q10.787 3.868 9.897 3.492Q9.007 3.117 7.999 3.117ZM7.277 15.897Q7.12 15.697 7.142 15.443Q7.164 15.19 7.364 15.014Q7.563 14.86 7.816 14.882Q8.068 14.904 8.243 15.103Q8.896 15.914 9.875 16.399Q10.853 16.883 12 16.883H16.003L15.46 16.32Q15.263 16.144 15.263 15.89Q15.263 15.637 15.46 15.46Q16.112 14.788 16.498 13.898Q16.883 13.008 16.883 12Q16.883 10.853 16.399 9.875Q15.914 8.896 15.103 8.243Q14.904 8.068 14.882 7.816Q14.86 7.563 15.014 7.364Q15.19 7.164 15.443 7.142Q15.697 7.12 15.897 7.277Q16.926 8.124 17.521 9.356Q18.117 10.587 18.117 12Q18.117 13.098 17.752 14.086Q17.387 15.075 16.737 15.873L17.94 17.06Q18.133 17.257 18.123 17.508Q18.113 17.76 17.949 17.938Q17.785 18.117 17.5 18.117H12Q10.587 18.117 9.356 17.521Q8.124 16.926 7.277 15.897Z" />
    </svg>
  )
}

function CodingModeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <PixelIcon name="code" size={15} box={20} small />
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
          className="noa-titlebar-nav relative z-50 flex min-w-0 items-center gap-1"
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
            left: Math.max(156, (sidebarTarget ?? sidebarWidth) - 62),
            opacity: sidebarOpen ? 1 : 0,
            transform: "translateY(var(--noa-titlebar-lift, 0px))",
          }}
        >
          {modePill}
        </div>
      </div>
      {/* Only the title itself opts out of dragging; the empty titlebar around it still moves the window. */}
      <div
        className={`absolute inset-y-0 flex min-w-0 items-center justify-start ${resizing ? "" : "transition-[left,right] duration-500 ease-in-out"}`}
        style={{ left: sidebarOpen ? sidebarWidth + 12 : 164, right: rightWidth + 52 }}
      >
        <div className="noa-titlebar-caption flex min-w-0 items-center" style={noDragRegion}>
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
