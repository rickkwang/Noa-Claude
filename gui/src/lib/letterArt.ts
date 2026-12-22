import { LETTER_PIXELS } from "./letterFrames"

// Pixel art drawn here: the collectible stamps, and the coffee-themed paper.

// Each stamp is a small scene on a 48x50 grid: dotted scenery, Clawd at (x, y), then what he is busy with.
// Layers list "colour x,y,width,height ..." and are painted in order; dots are "x,y" pairs.
interface Scene { at: [number, number]; dots: string; layers: string[] }

const line = (y: number, from = 1, to = 47, step = 2) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => `${from + i * step},${y}`).join(" ")

export const STAMPS: { id: string; name: string; scene?: Scene }[] = [
  { id: "skate", name: "滑冰" },
  { id: "coffee", name: "咖啡", scene: {
    at: [6, 24],
    dots: `${line(41)} ${line(44, 3, 45, 4)} 6,6 8,6 10,6 6,8 10,8 6,10 8,10 10,10 6,12 10,12 6,14 8,14 10,14 40,7 43,10 37,12 34,5`,
    layers: [
      "#b0aea5 36,18,1,3 37,15,1,3 36,12,1,3 40,19,1,3 39,16,1,3 40,13,1,3",
      "#f5f4ed 31,24,13,14 32,38,11,1",
      "#c4bdae 41,24,3,14 44,27,3,2 46,29,1,5 44,34,3,2",
      "#7a4a32 32,24,11,2",
      "#d97757 34,30,2,2 38,30,2,2 34,32,6,1 35,33,4,1 36,34,2,1",
      "#9c9a92 28,39,19,1 31,40,13,1",
    ],
  } },
  { id: "moon", name: "夜班", scene: {
    at: [12, 26],
    dots: `${line(43)} ${line(46, 2, 46, 4)} 5,8 11,4 17,11 26,5 44,19 3,20 29,14 9,16 22,3`,
    layers: [
      "#e8c468 36,4,6,2 34,6,6,2 33,8,5,6 34,14,6,2 36,16,6,2 40,14,3,2 41,6,2,1",
      "#c2d9f0 7,10,1,3 6,11,3,1 24,9,1,3 23,10,3,1",
      "#3d377c 16,24,16,2 18,22,12,2 22,20,9,2 28,21,5,2 31,23,3,3",
      "#f5f4ed 32,26,3,3 16,25,16,1",
      "#9c9a92 16,33,16,9 14,42,20,1",
      "#c2d9f0 18,35,12,5",
      "#5490cc 20,36,6,1 20,38,8,1",
    ],
  } },
  { id: "bug", name: "虫子", scene: {
    at: [4, 25],
    dots: `${line(42)} 8,8 13,13 40,7 44,14 38,22 40,45 12,45`,
    layers: [
      "#5e5d59 25,19,5,1 24,20,1,1 30,20,1,1 23,21,1,3 31,21,1,3 24,24,1,1 30,24,1,1 25,25,5,1 27,26,1,3 27,33,1,1",
      "#c2d9f0 25,20,5,5 24,21,1,3 30,21,1,3",
      "#f5f4ed 25,21,1,2 26,21,1,1",
      "#ac3c3a 37,36,6,1 36,37,8,3 37,40,6,1",
      "#141413 34,38,2,2 40,36,1,5 38,37,1,1 42,37,1,1 38,39,1,1 42,39,1,1",
      "#5e5d59 37,41,1,1 40,41,1,1 43,41,1,1",
      "#5a8f5a 46,37,1,5 45,39,1,2 47,40,1,1",
    ],
  } },
  { id: "duck", name: "小黄鸭", scene: {
    at: [3, 19],
    dots: `${line(39, 1, 47, 3)} ${line(43, 3, 45, 3)} ${line(47, 2, 46, 4)} 34,7 40,5 44,12 8,9 16,5`,
    layers: [
      "#f2c14e 32,17,9,3 30,20,12,7 32,27,9,2 30,29,13,2 28,31,19,6 30,37,15,2 45,28,2,3",
      "#d9a63a 28,34,19,3 32,31,9,2",
      "#141413 33,21,2,2",
      "#d97757 26,23,5,2 27,25,4,1",
      "#5490cc 1,35,27,2 0,37,48,2",
      "#c2d9f0 4,35,5,1 14,35,6,1 34,37,8,1 8,41,6,1 30,45,7,1",
    ],
  } },
  { id: "ship", name: "发布", scene: {
    at: [2, 27],
    dots: `${line(45)} 6,5 12,12 19,4 24,15 44,6 41,17 8,20 29,3 3,13 46,28`,
    layers: [
      "#f5f4ed 35,6,4,2 34,8,6,3 33,11,8,17",
      "#c4bdae 39,11,2,17 38,8,2,3",
      "#d97757 36,3,2,3 35,4,4,2 30,22,3,8 41,22,3,8 29,26,1,6 44,26,1,6",
      "#0b3259 35,13,4,6 34,14,6,4",
      "#5490cc 35,14,4,4",
      "#9c9a92 34,28,6,2",
      "#f2c14e 34,30,6,4 35,34,4,3 36,37,2,3",
      "#d97757 36,30,2,4",
      "#e8e6dc 29,40,6,4 32,38,4,4 38,39,6,4 42,41,5,3 26,42,5,2 35,42,5,2",
    ],
  } },
  { id: "rain", name: "雨天", scene: {
    at: [6, 26],
    dots: `${line(43)} ${line(46, 2, 46, 4)}`,
    layers: [
      "#5490cc 23,12,13,2 18,14,23,3 13,17,33,3 13,20,4,1 23,20,5,1 32,20,5,1 42,20,4,1",
      "#5e5d59 29,9,1,3 29,20,1,10 29,34,1,4 27,37,2,1 27,36,1,1",
      "#c2d9f0 4,8,1,3 43,5,1,3 9,17,1,3 3,27,1,3 41,27,1,3 6,36,1,3 44,35,1,3 2,44,9,1 36,44,9,1",
    ],
  } },
  { id: "book", name: "读书", scene: {
    at: [11, 23],
    dots: `${line(41)} 6,6 12,12 20,5 30,9 8,20`,
    layers: [
      "#f2c14e 39,18,6,2 38,20,8,3",
      "#5e5d59 41,23,1,16 38,39,7,2",
      "#5490cc 11,33,12,8 23,34,1,7 24,33,12,8",
      "#f5f4ed 12,32,4,7 16,33,4,7 20,34,3,6 31,32,4,7 27,33,4,7 24,34,3,6",
      "#9c9a92 14,34,3,1 17,36,4,1 30,34,3,1 26,36,4,1 14,36,2,1 31,36,2,1",
      "#ac3c3a 1,38,8,3",
      "#5a8f5a 2,35,7,3",
    ],
  } },
  { id: "plant", name: "浇花", scene: {
    at: [2, 25],
    dots: `${line(41)} ${line(44, 3, 45, 4)} 8,8 16,5 30,10 44,6`,
    layers: [
      "#5490cc 24,29,8,7 26,26,5,1 26,27,1,2 30,27,1,2 32,31,2,2 34,29,2,2 36,27,2,3",
      "#c2d9f0 39,29,1,2 40,32,1,2 38,33,1,1",
      "#0b3259 24,34,8,1",
      "#5a8f5a 42,27,1,8 40,30,2,1 43,31,2,1",
      "#f2c14e 41,21,3,7 39,23,7,3",
      "#7a4a32 42,24,1,1 37,35,11,2 38,37,9,4",
    ],
  } },
  { id: "cake", name: "蛋糕", scene: {
    at: [3, 25],
    dots: `${line(44, 3, 45, 4)} 6,6 14,12 24,7 44,10 32,4`,
    layers: [
      "#f5f4ed 29,31,16,10",
      "#e39a9a 29,31,16,3 31,34,2,2 36,34,2,3 42,34,2,1",
      "#7a4a32 29,37,16,2",
      "#5490cc 36,24,2,7",
      "#f2c14e 36,20,2,3 10,16,2,2 41,17,2,2",
      "#5e5d59 36,23,1,1",
      "#5a8f5a 20,19,2,2 30,13,2,2",
      "#9c9a92 27,41,20,1",
    ],
  } },
]

const svgUrl = (viewBox: string, body: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='${viewBox}'>${body}</svg>`)}")`

export function stampPicture(id: string, dark: boolean): string | undefined {
  const scene = STAMPS.find((stamp) => stamp.id === id)?.scene
  if (!scene) return
  // Perforated edge: a paper rectangle with bites taken out all round.
  const holes = [...Array(9).keys()].flatMap((i) => [[6 + i * 11.55, 0], [6 + i * 11.55, 126]]).concat([...Array(11).keys()].flatMap((i) => [[0, 6 + i * 11.4], [104.4, 6 + i * 11.4]]))
  const paper = `<mask id='m'><rect width='104.4' height='126' fill='white'/>${holes.map(([x, y]) => `<circle cx='${x}' cy='${y}' r='3'/>`).join("")}</mask><rect width='104.4' height='126' fill='#fdfdfb' mask='url(#m)'/><path fill='${dark ? "#141413" : "#dedcd1"}' d='M9 9h86.4v90H9z'/>`
  const unit = 1.8
  const box = (spec: string, dx = 0, dy = 0) => spec.split(" ").map((part) => {
    const [x, y, width, height] = part.split(",").map(Number)
    return `M${9 + (x! + dx) * unit} ${9 + (y! + dy) * unit}h${width! * unit}v${height! * unit}h-${width! * unit}z`
  }).join("")
  const paint = (fill: string, d: string) => `<path fill='${fill}' d='${d}'/>`
  const dots = scene.dots.split(" ").map((point) => { const [x, y] = point.split(",").map(Number); return `M${9 + x! * unit} ${9 + y! * unit}h0` }).join("")
  // Clawd is the same flat figure as on the composer.
  const [x, y] = scene.at
  const clawd = Object.entries(LETTER_PIXELS[0]!).map(([fill, spec]) => paint(fill, box(spec, x, y))).join("")
  const layers = scene.layers.map((layer) => { const space = layer.indexOf(" "); return paint(layer.slice(0, space), box(layer.slice(space + 1))) }).join("")
  const scenery = `<path d='${dots}' stroke='${dark ? "#e8e6dc" : "#5e5d59"}' stroke-width='1.2' stroke-linecap='round'/>`
  return svgUrl("0 0 104.4 126", `${paper}${scenery}${clawd}${layers}<text x='11' y='115.4' font-family='ui-monospace,Menlo,monospace' font-size='9.4' font-weight='700' letter-spacing='1.3' fill='#141413'>NOA CLAUDE</text>`)
}

const CUP = ["..x..x....", ".x..x.....", "..........", "xxxxxxx...", "x.....xxx.", "x.....x.x.", "x.....xxx.", ".x...x....", "..xxx....."]
const BRACES = ["..xx.x....", "..x...x...", "..x....x..", ".x......x.", "..x....x..", "..x...x...", "..xx.x...."]

// A row of cups and brackets as dots, in the manner of the other two papers.
export function coffeePicture(kind: "top" | "liner", dark: boolean): string {
  const [width, height] = kind === "top" ? [756, 192] : [528, 250]
  const rows = kind === "top" ? 1 : 3
  let d = ""
  if (kind === "top") for (let x = 6; x < width; x += 15) d += `M${x} 34h0`
  for (let r = 0; r < rows; r++) for (let i = 0; i < Math.floor(width / 100); i++) {
    const art = (i + r) % 2 ? BRACES : CUP
    art.forEach((row, y) => [...row].forEach((cell, x) => { if (cell === "x") d += `M${30 + i * (kind === "top" ? 104 : 100) + x * 6} ${58 + r * 70 + y * 7}h0` }))
  }
  return svgUrl(`0 0 ${width} ${height}`, `<path d='${d}' stroke='${dark ? "#b0aea5" : "#87867f"}' stroke-width='4' stroke-linecap='round'/>`)
}
