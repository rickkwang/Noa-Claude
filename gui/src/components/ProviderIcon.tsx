import { useMemo } from "react"
import { resolveIconSize, type IconSize } from "../lib/icons"
import { providerIcons } from "../lib/providerIcons"

export function ProviderIcon({ type, size = "sm", className }: { type: string; size?: IconSize; className?: string }) {
  const icon = providerIcons[type]
  const px = resolveIconSize(size)
  // A fresh object each render makes React re-parse the markup.
  const html = useMemo(() => ({ __html: icon?.body ?? "" }), [icon])
  if (!icon) return null
  return (
    <svg
      width={px}
      height={px}
      viewBox={icon.viewBox}
      fill="currentColor"
      className={`shrink-0 ${className ?? ""}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={html}
    />
  )
}
