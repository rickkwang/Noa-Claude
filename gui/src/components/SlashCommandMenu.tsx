import { useEffect, useRef, type KeyboardEvent } from "react"
import type { ComposerCommand } from "../agent/commands"
import { Check, ChevronRight, type IconSize } from "../lib/icons"
import type { VectorIconName } from "../lib/vectorIcons"
import { VectorIcon } from "./VectorIcon"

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

export function SlashCommandMenu({
  items,
  compact,
  index,
  title,
  query,
  disabled,
  closing,
  onIndex,
  onSelect,
  onQuery,
  onKeyDown,
}: {
  items: ComposerCommand[]
  compact: boolean
  index: number
  title?: string
  query?: string
  disabled: boolean
  closing?: boolean
  onIndex: (index: number) => void
  onSelect: (command: ComposerCommand) => void
  onQuery?: (query: string) => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [index])
  return (
    <div data-compact-commands={compact || undefined} data-state={closing ? "closing" : "open"} className="noa-slash-menu noa-floating-panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-panel bg-[var(--bg-card)]">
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
        {!items.length && (
          <p className="m-0 px-3 py-5 text-center text-body text-[var(--sidebar-text-muted)]">
            {disabled ? "Loading commands…" : "No commands found"}
          </p>
        )}
        {items.map((command, i) => {
          return (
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
          )
        })}
      </div>
    </div>
  )
}
