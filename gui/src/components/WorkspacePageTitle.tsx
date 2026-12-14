import type { ReactNode } from "react"

export function WorkspacePageTitle({ id, children }: { id?: string; children: ReactNode }) {
  return <h1 id={id} className="m-0 noa-serif text-[26px] leading-8 text-[var(--text-primary)]">{children}</h1>
}
