import { registerIconImages } from "./lib/pixelIcons"

// Classic Mac icons and the Geneva bitmap face are Apple's, so src/assets/system7 is git-ignored and may be missing:
// the System 7 preset then keeps its 1-bit icons and the system's own Geneva.
const icons = import.meta.glob<string>("./assets/system7/*.png", { eager: true, query: "?url", import: "default" })
registerIconImages(Object.entries(icons).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -4), url]))

const [geneva] = Object.values(import.meta.glob<string>("./assets/system7/geneva-12.woff2", { eager: true, query: "?url", import: "default" }))
if (geneva) {
  // 12px at the 14px text size, where its pixels land on whole ones.
  const style = document.createElement("style")
  style.textContent = `@font-face { font-family: "Geneva 12"; src: url("${geneva}") format("woff2"); size-adjust: 85.714%; }`
  document.head.append(style)
}
