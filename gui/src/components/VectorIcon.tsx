import { useMemo } from "react"
import { resolveIconSize, type IconSize } from "../lib/icons"
import { pixelMarkup } from "../lib/pixelIcons"
import { vectorIcons, type VectorIconName } from "../lib/vectorIcons"

export function VectorIcon({ name, size = "sm", className, ...rest }: {
  name: VectorIconName
  size?: IconSize
  className?: string
  "aria-hidden"?: boolean
}) {
  const icon = vectorIcons[name]
  const px = resolveIconSize(size)
  // A fresh object each render makes React re-parse the markup.
  const html = useMemo(() => ({ __html: pixelMarkup(name, px, Number(icon.viewBox.split(" ")[2])) + icon.body }), [icon, name, px])
  return (
    <svg
      width={px}
      height={px}
      viewBox={icon.viewBox}
      fill="none"
      className={className}
      aria-hidden={rest["aria-hidden"] ?? true}
      dangerouslySetInnerHTML={html}
    />
  )
}
