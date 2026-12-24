import type { ComponentType } from "react"
import { Globe, X, type IconSize } from "../lib/icons"

export interface NewTabTool {
  id: string
  title: string
  icon: ComponentType<{ size?: IconSize; className?: string }>
  keys?: string[]
}

// A shortcut as separate key glyphs with tight inline spacing.
export function ShortcutKeys({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={`noa-shortcut-keys inline-flex shrink-0 items-baseline gap-[0.15em] text-caption font-normal ${className ?? ""}`}>
      {keys.map((key, index) => <kbd key={index} className="font-[inherit]">{key}</kbd>)}
    </span>
  )
}

// An empty panel: the tools that can open as a tab, as one centered list with each tool's shortcut.
export function NewTabPage({ groups, onSelect, suggested = [], onOpenUrl, onDismissUrl }: { groups: NewTabTool[][]; onSelect: (id: string) => void; suggested?: string[]; onOpenUrl?: (url: string) => void; onDismissUrl?: (url: string) => void }) {
  return (
    <div className="noa-new-tab-page flex min-h-0 flex-1 flex-col overflow-y-auto select-none">
      <div className="noa-new-tab-inner flex min-h-full w-full flex-col">
        <nav aria-label="Tools" className="noa-new-tab-nav m-auto flex w-full flex-col">
          {groups.flat().map((tool) => {
            const Icon = tool.icon
            return (
              <button key={tool.id} type="button" onClick={() => onSelect(tool.id)} className="noa-new-tab-row flex w-full min-w-0 items-center text-start font-normal">
                <Icon size="md" className="noa-new-tab-icon shrink-0" />
                <span className="min-w-0 flex-1 truncate">{tool.title}</span>
                {tool.keys?.length ? <ShortcutKeys keys={tool.keys} className="noa-new-tab-shortcut ms-2" /> : null}
              </button>
            )
          })}
        </nav>
        {suggested.length > 0 && <section className="mx-auto mt-8 flex w-full max-w-3xl flex-col gap-stack" aria-label="Suggested websites">
          <h3 className="m-0 ps-2 text-chat-sm font-normal text-[var(--text-primary)]">Suggested</h3>
          <div className="grid grid-cols-1 gap-stack @md:grid-cols-2">
            {suggested.map(url => <div key={url} className="noa-suggested-site relative min-w-0 rounded-xl">
              <button type="button" title={url} onClick={() => onOpenUrl?.(url)} className="flex min-h-28 w-full flex-col items-center justify-center gap-stack rounded-xl px-8 py-5 text-chat-sm text-[var(--text-primary)]">
                <Globe size="xl" className="text-[var(--text-secondary)]" />
                <span className="max-w-full truncate">{new URL(url).host}</span>
              </button>
              <button type="button" aria-label={`Dismiss ${new URL(url).host} suggestion`} onClick={() => onDismissUrl?.(url)} className="noa-terminal-action absolute right-2 top-2 flex size-6 items-center justify-center rounded-[var(--noa-highlight-radius-xs)] text-[var(--text-tertiary)]"><X size="sm" /></button>
            </div>)}
          </div>
        </section>}
      </div>
    </div>
  )
}
