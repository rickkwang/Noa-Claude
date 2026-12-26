import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { createPortal } from "react-dom"
import type { ComposerCommand } from "../agent/commands"
import { Check, ChevronRight, type IconSize } from "../lib/icons"
import type { VectorIconName } from "../lib/vectorIcons"
import { VectorIcon } from "./VectorIcon"

export type SlashMenuEntry =
  | { kind: "header"; key: string; label: string }
  | { kind: "separator"; key: string }
  | {
      kind: "command"
      key: string
      command: ComposerCommand
      label?: string
      muted?: boolean
      hint?: string
    }
  | {
      kind: "submenu"
      key: string
      label: string
      muted?: boolean
      hint?: string
      disabled?: boolean
      items: ComposerCommand[]
    }

function CommandIcon({ command, size = "sm" }: { command: ComposerCommand; size?: IconSize }) {
  const name = command.name.toLowerCase()
  const icon: VectorIconName =
    command.action === "new" ? "plus-circle"
      : command.action === "resume" ? "history"
        : command.action === "model" ? "sparkles"
          : command.action === "effort" ? "gauge"
            : command.action === "permissions" ? "shield"
              : command.action === "plan" ? "map"
                : command.action === "settings" ? "sliders"
                  : command.action === "context" ? "chart"
                    : command.action === "status" ? "activity"
                      : command.action === "usage" ? "gauge"
                        : command.action === "stats" ? "chart"
                          : command.action === "rewind" ? "undo"
                            : command.action === "memory" ? "brain"
                              : command.action === "mcp" ? "mcp"
                                : command.action === "theme" ? "sliders"
                                  : command.action === "output-style" ? "chat-bubble"
                                    : command.action === "advisor" ? "person-group"
                                      : command.action === "diff" ? "pane-changes"
                                        : command.action === "hooks" ? "sidebar-sliders"
                                          : command.action === "plugin" ? "sidebar-library"
                                            : command.action === "help" ? "help"
                                              : command.action === "stop" ? "stop"
                                                : command.action === "reload" ? "refresh"
                                                  : name.includes("review") ? "bug"
                                                    : name.includes("compact") ? "dashed"
                                                      : name.includes("mcp") ? "mcp"
                                                        : name.includes("memor") ? "brain"
                                                          : name.includes("agent") ? "person-group"
                                                            : command.group === "Skills" ? "sparkle-fill" : "text-page"
  return (
    <VectorIcon
      name={icon}
      size={size}
      className={
        command.group === "Skills"
          ? "shrink-0 text-[var(--skill-color,var(--sidebar-text-muted))]"
          : "shrink-0 text-[var(--sidebar-text-muted)]"
      }
    />
  )
}

function SlashSubmenuFlyout({
  menuRef,
  anchorRow,
  label,
  items,
  selectedIndex,
  onIndex,
  onSelect,
}: {
  menuRef: React.RefObject<HTMLDivElement | null>
  anchorRow: HTMLButtonElement | null
  label: string
  items: ComposerCommand[]
  selectedIndex: number
  onIndex: (index: number) => void
  onSelect: (command: ComposerCommand) => void
}) {
  const flyoutRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({ left: -9999, top: -9999, ready: false })

  useLayoutEffect(() => {
    const flyout = flyoutRef.current
    const menu = menuRef.current
    if (!flyout || !menu || !anchorRow) return
    const menuRect = menu.getBoundingClientRect()
    const rowRect = anchorRow.getBoundingClientRect()
    const flyoutRect = flyout.getBoundingClientRect()
    const gap = 6
    let left = menuRect.right + gap
    if (left + flyoutRect.width > window.innerWidth - 8) {
      left = Math.max(8, menuRect.left - flyoutRect.width - gap)
    }
    const maxTop = Math.max(8, window.innerHeight - flyoutRect.height - 8)
    const top = Math.max(8, Math.min(rowRect.top - 6, maxTop))
    setCoords({ left, top, ready: true })
  }, [menuRef, anchorRow, items.length])

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [selectedIndex])

  return createPortal(
    <div
      ref={flyoutRef}
      role="listbox"
      aria-label={label}
      data-state="open"
      style={{
        left: coords.left,
        top: coords.top,
        visibility: coords.ready ? "visible" : "hidden",
      }}
      className="noa-slash-submenu noa-floating-panel font-ui"
      onMouseDown={(event) => event.preventDefault()}
    >
      <div
        ref={listRef}
        className="noa-slash-list noa-scroll-fade [--edge-fade-distance:12px] max-h-[min(384px,calc(100vh-16px))] overflow-y-auto"
      >
        {!items.length && (
          <p className="m-0 px-3 py-4 text-center text-body text-[var(--sidebar-text-muted)]">
            No items available
          </p>
        )}
        {items.map((command, i) => (
          <div key={`${command.action ?? "cli"}:${command.value ?? command.name}`}>
            <button
              id={`noa-slash-sub-option-${i}`}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={i === selectedIndex}
              aria-disabled={command.disabled || undefined}
              onMouseEnter={() => onIndex(i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(command)}
              title={command.description}
              className={`noa-slash-option flex w-full items-center gap-related text-left ${i === selectedIndex ? "is-selected" : ""} ${command.disabled ? "opacity-40" : ""}`}
            >
              <span className="noa-slash-command-label min-w-0 flex-1 truncate">
                {command.name}
              </span>
              {command.active ? (
                <Check size="sm" className="shrink-0 text-[var(--text-primary)]" />
              ) : null}
            </button>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  )
}

export function SlashCommandMenu({
  items,
  entries,
  compact,
  index,
  openSubmenuKey,
  submenuIndex = 0,
  title,
  query,
  disabled,
  closing,
  onIndex,
  onSelect,
  onOpenSubmenu,
  onSubmenuIndex,
  onQuery,
  onKeyDown,
}: {
  items: ComposerCommand[]
  entries?: SlashMenuEntry[]
  compact: boolean
  index: number
  openSubmenuKey?: string
  submenuIndex?: number
  title?: string
  query?: string
  disabled: boolean
  closing?: boolean
  onIndex: (index: number) => void
  onSelect: (command: ComposerCommand) => void
  onOpenSubmenu?: (key: string | undefined, enterKeyboard?: boolean) => void
  onSubmenuIndex?: (index: number) => void
  onQuery?: (query: string) => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [index])

  const structured = !!entries?.length
  const activeSubmenu = structured
    ? entries.find(
        (entry): entry is Extract<SlashMenuEntry, { kind: "submenu" }> =>
          entry.kind === "submenu" && entry.key === openSubmenuKey,
      )
    : undefined

  let selectableCursor = 0

  return (
    <div
      ref={menuRef}
      data-compact-commands={compact || undefined}
      data-state={closing ? "closing" : "open"}
      className="noa-slash-menu noa-floating-panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-panel bg-[var(--bg-card)]"
    >
      {title && onQuery ? (
        <div className="flex h-9 items-center gap-related px-3 text-[var(--sidebar-text-muted)]">
          <VectorIcon name="search" size="sm" className="shrink-0" />
          <input
            autoFocus
            role="combobox"
            aria-autocomplete="list"
            aria-controls="noa-slash-commands"
            aria-activedescendant={items[index] ? `noa-slash-option-${index}` : undefined}
            aria-label="Search commands"
            autoComplete="off"
            placeholder="Search"
            spellCheck={false}
            value={query ?? ""}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 border-0 bg-transparent text-body text-[var(--text-primary)] outline-none placeholder:text-[var(--sidebar-text-muted)]"
          />
        </div>
      ) : null}
      <div
        ref={list}
        id="noa-slash-commands"
        role="listbox"
        aria-label={title ?? "Commands and skills"}
        className="noa-slash-list noa-scroll-fade [--edge-fade-distance:24px] max-h-[min(420px,55vh)] overflow-y-auto py-1 pl-2"
      >
        {structured ? (
          entries.map((entry) => {
            if (entry.kind === "header") {
              return (
                <div key={entry.key} role="presentation" className="noa-slash-section-header">
                  {entry.label}
                </div>
              )
            }
            if (entry.kind === "separator") {
              return <div key={entry.key} role="separator" className="noa-slash-separator" />
            }
            const optionIndex = selectableCursor++
            if (entry.kind === "submenu") {
              const isOpen = openSubmenuKey === entry.key
              const isSelected = optionIndex === index
              return (
                <div key={entry.key}>
                  <button
                    ref={(node) => {
                      if (node) rowRefs.current.set(entry.key, node)
                      else rowRefs.current.delete(entry.key)
                    }}
                    id={`noa-slash-option-${optionIndex}`}
                    type="button"
                    tabIndex={-1}
                    role="option"
                    aria-selected={isSelected}
                    aria-haspopup="listbox"
                    aria-expanded={isOpen}
                    aria-disabled={entry.disabled || undefined}
                    data-submenu-open={isOpen ? "true" : undefined}
                    onMouseEnter={() => {
                      onIndex(optionIndex)
                      if (!entry.disabled) onOpenSubmenu?.(entry.key, false)
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (!entry.disabled) onOpenSubmenu?.(entry.key, true)
                    }}
                    className={`noa-slash-option flex w-full items-center gap-related text-left ${isSelected ? "is-selected" : ""} ${entry.disabled ? "opacity-40" : ""}`}
                  >
                    <span className={`noa-slash-command-label min-w-0 flex-1 truncate ${entry.muted ? "text-[var(--sidebar-text-muted)]" : ""}`}>
                      {entry.label}
                    </span>
                    {entry.hint ? (
                      <span className="max-w-[160px] shrink-0 truncate text-chat-sm leading-[17px] text-[var(--sidebar-text-muted)]">
                        {entry.hint}
                      </span>
                    ) : null}
                    <ChevronRight size="sm" className="-me-1 shrink-0 text-[var(--sidebar-text-muted)]" />
                  </button>
                </div>
              )
            }
            const { command } = entry
            const isSelected = optionIndex === index
            return (
              <div key={entry.key}>
                <button
                  id={`noa-slash-option-${optionIndex}`}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={command.disabled || undefined}
                  onMouseEnter={() => {
                    onIndex(optionIndex)
                    onOpenSubmenu?.(undefined, false)
                  }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(command)}
                  title={command.description}
                  className={`noa-slash-option flex w-full items-center gap-related text-left ${isSelected ? "is-selected" : ""} ${command.disabled ? "opacity-40" : ""}`}
                >
                  <span className={`noa-slash-command-label min-w-0 flex-1 truncate ${entry.muted ? "text-[var(--sidebar-text-muted)]" : ""}`}>
                    {entry.label ?? command.name}
                  </span>
                  {entry.hint ? (
                    <span className="max-w-[160px] shrink-0 truncate text-chat-sm leading-[17px] text-[var(--sidebar-text-muted)]">
                      {entry.hint}
                    </span>
                  ) : null}
                </button>
              </div>
            )
          })
        ) : (
          <>
            {!items.length && (
              <p className="m-0 px-3 py-5 text-center text-body text-[var(--sidebar-text-muted)]">
                {disabled ? "Loading commands…" : "No commands found"}
              </p>
            )}
            {items.map((command, i) => (
              <div key={`${command.action ?? "cli"}:${command.name}`}>
                <button
                  id={`noa-slash-option-${i}`}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={i === index}
                  aria-disabled={command.disabled || undefined}
                  onMouseEnter={() => onIndex(i)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(command)}
                  title={command.description}
                  className={`noa-slash-option flex w-full items-center gap-related rounded-xl px-2 py-1 text-left text-chat-sm leading-[18px] ${i === index ? "is-selected" : ""} ${command.disabled ? "opacity-40" : ""}`}
                >
                  <CommandIcon command={command} />
                  <span className={`${command.description ? "max-w-[60%] flex-none" : "min-w-0 flex-1"} noa-slash-command-label truncate`}>
                    {command.name}
                  </span>
                  {command.description ? (
                    <span className="noa-slash-command-description min-w-0 flex-1 truncate text-[var(--sidebar-text-muted)]">
                      {command.description}
                    </span>
                  ) : null}
                  {command.active ? (
                    <Check size="sm" className="shrink-0" />
                  ) : command.action &&
                    ["model", "effort", "permissions", "skills", "help", "theme", "output-style", "advisor", "rewind", "memory"].includes(command.action) &&
                    command.value === undefined ? (
                    <ChevronRight size="xs" className="shrink-0 text-[var(--sidebar-text-muted)]" />
                  ) : null}
                </button>
              </div>
            ))}
          </>
        )}
      </div>
      {activeSubmenu && !closing ? (
        <SlashSubmenuFlyout
          menuRef={menuRef}
          anchorRow={rowRefs.current.get(activeSubmenu.key) ?? null}
          label={activeSubmenu.label}
          items={activeSubmenu.items}
          selectedIndex={submenuIndex}
          onIndex={(next) => onSubmenuIndex?.(next)}
          onSelect={onSelect}
        />
      ) : null}
    </div>
  )
}
