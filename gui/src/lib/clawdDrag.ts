import { flushSync } from "react-dom"

// CSS px per cell of the 24-cell-wide Clawd: scenes are 2750 units in an 80px box, 50 units to the cell.
export const PIXEL_SCALE = 16 / 11
const GRAVITY = 1500
const CANVAS = { w: 300, h: 250, feetX: 150, feetY: 165 } as const
const LAND_HOLD: Record<Gear, number> = { parachute: 0.92, wingsuit: 0.75, jetpack: 0.75, hop: 0.6 }
const C = {
  body: "#d87656", eye: "#000000", gray: "#8b8b8b", dark: "#5f5e5a",
  chute: "#c6613f", cream: "#ebdbbc", lens: "#dcdad2", flameOut: "#e8743b",
  flameIn: "#f2b84b", belly: "#be684d",
} as const

type Gear = "parachute" | "wingsuit" | "jetpack" | "hop"
type Phase = "carried" | "falling" | "starting" | "flying" | "settling" | "landed"
type EyeExpr = "open" | "wide" | "shut" | "happy"
type Vec2 = { x: number; y: number }
type Puff = { x: number; y: number; vx: number; vy: number; life: number; age: number }
type World = { home(): Vec2; size(): { width: number; height: number } }
type RectFn = (color: string, x: number, y: number, w: number, h: number) => void

const ZERO: Vec2 = { x: 0, y: 0 }
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
const expLerp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt)
const tick12 = (sec: number) => Math.floor(sec * 12)

function chooseGear(at: Vec2, home: Vec2, vel: Vec2): Gear {
  const dy = home.y - at.y
  const dx = Math.abs(home.x - at.x)
  if (dy < 64) return dy > -6 && dx < 150 ? "hop" : "jetpack"
  if (Math.abs(vel.x) > 650) return "wingsuit"
  return dx > 3.5 * dy ? "jetpack" : "parachute"
}

class ClawdFlight {
  phase: Phase = "carried"
  gear: Gear | undefined
  at: Vec2
  velocity: Vec2 = { x: 0, y: 0 }
  time = 0
  phaseTime = 0
  lean = 0
  thrust = 0
  progress = 0
  puffs: Puff[] = []

  private leanVel = 0
  private startedAt = 0
  private duration = 1
  private from: Vec2 = { x: 0, y: 0 }
  private goal: Vec2 = { x: 0, y: 0 }
  private leave: Vec2 = { x: 0, y: 0 }
  private arrive: Vec2 = { x: 0, y: 0 }
  private lastPuffAt = 0

  constructor(start: Vec2, private world: World) { this.at = start }

  get isHome(): boolean { return this.phase === "landed" && this.phaseTime > LAND_HOLD[this.gear ?? "hop"] }

  carry(pos: Vec2, vel: Vec2): void {
    if (this.phase !== "carried") { this.enter("carried"); this.gear = undefined }
    this.at = this.inWindow(pos)
    this.velocity = vel
  }

  release(vel: Vec2): void {
    const home = this.world.home()
    const maxUp = -Math.sqrt(2 * GRAVITY * Math.max(0, this.at.y - 72))
    this.velocity = { x: clamp(vel.x, -1600, 1600), y: clamp(vel.y, Math.max(maxUp, -1100), 300) }
    this.gear = chooseGear(this.at, home, this.velocity)
    const dist = Math.hypot(home.x - this.at.x, home.y - this.at.y)
    if (this.gear === "parachute") this.enter("falling")
    else if (this.gear === "jetpack") this.enter("starting")
    else if (this.gear === "hop") { this.startCurve(home, clamp(0.32 + dist / 600, 0.34, 0.6)); this.enter("flying") }
    else { this.startCurve(home, clamp(0.9 + dist / 520, 1.3, 2.8)); this.aimGlide(); this.enter("flying") }
  }

  step(dt: number): void {
    this.time += dt
    this.phaseTime += dt
    const home = this.world.home()
    if (this.phase === "landed") {
      const k = expLerp(18, dt)
      this.at = { x: this.at.x + (home.x - this.at.x) * k, y: this.at.y + (home.y - this.at.y) * k }
    } else if (this.phase === "carried") {
      const decay = Math.exp(-12 * dt)
      this.velocity = { x: this.velocity.x * decay, y: this.velocity.y * decay }
    } else if (this.gear === "parachute") this.flyParachute(home, dt)
    else if (this.gear === "jetpack") this.flyJetpack(home, dt)
    else this.followCurve(home, dt)
    this.swing(home, dt)
    this.drift(dt)
  }

  private enter(next: Phase): void { this.phase = next; this.phaseTime = 0 }

  private inWindow({ x, y }: Vec2): Vec2 {
    const { width, height } = this.world.size()
    const home = this.world.home()
    return {
      x: clamp(x, Math.min(34, home.x), Math.max(width - 34, home.x)),
      y: clamp(y, Math.min(28, home.y - 36), Math.max(height - 4, home.y)),
    }
  }

  private move(dt: number): void {
    this.at = this.inWindow({ x: this.at.x + this.velocity.x * dt, y: this.at.y + this.velocity.y * dt })
  }

  private land(home: Vec2): void {
    this.velocity = { x: 0, y: 0 }
    this.lean = 0
    this.leanVel = 0
    this.enter("landed")
    for (const s of [-1, 1]) {
      for (const t of [1, 2]) {
        this.puff({ x: home.x + s * 9 * PIXEL_SCALE, y: home.y - 2 }, { x: s * 55 * t, y: -14 * t }, 0.3 + 0.08 * t)
      }
    }
  }

  private flyParachute(home: Vec2, dt: number): void {
    if (this.phase !== "falling") {
      if (this.phase === "starting" && this.phaseTime > 0.34) this.enter("flying")
      this.followCurve(home, dt)
      return
    }
    this.velocity.y += GRAVITY * dt
    this.velocity.x *= Math.exp(-2.5 * dt)
    this.move(dt)
    const drop = Math.max(1, home.y - this.at.y)
    if ((this.velocity.y > 0 && this.phaseTime > 0.2) || drop < 70) {
      this.startCurve(home, clamp(Math.max(drop / 120, Math.abs(home.x - this.at.x) / 300), 1.2, 4))
      this.leave = { x: 0.5 * this.velocity.x * this.duration, y: clamp(this.velocity.y * this.duration, 0, 1.2 * drop) }
      this.arrive = { x: 0, y: 0.8 * drop }
      this.enter("starting")
    }
  }

  private flyJetpack(home: Vec2, dt: number): void {
    if (this.phase === "starting") {
      this.thrust = 0.2
      const decay = Math.exp(-9 * dt)
      this.velocity = { x: this.velocity.x * decay, y: this.velocity.y * decay + 900 * dt }
      this.move(dt)
      if (this.phaseTime > 0.25) this.enter("flying")
      return
    }
    const settling = this.phase === "settling"
    const target = { x: home.x, y: settling ? home.y + 3 : home.y - 36 }
    const [k, d] = settling ? [44, 11] : [20, 7.2]
    const ax = k * (target.x - this.at.x) - d * this.velocity.x
    const ay = k * (target.y - this.at.y) - d * this.velocity.y
    const aScale = Math.min(1, 2600 / Math.max(Math.hypot(ax, ay), 1))
    this.velocity.x += ax * aScale * dt
    this.velocity.y += ay * aScale * dt
    const dist = Math.hypot(target.x - this.at.x, target.y - this.at.y)
    const speed = Math.hypot(this.velocity.x, this.velocity.y)
    const cap = speed > 0 ? Math.min(1, (40 + 30 * Math.sqrt(dist)) / speed) : 1
    this.velocity.x *= cap
    this.velocity.y *= cap
    this.thrust = settling ? 0.35 : clamp(Math.max(0.55 - (ay * aScale) / 1400, Math.hypot(this.velocity.x, this.velocity.y) / 800), 0.4, 1)
    this.move(dt)
    const hit = Math.abs(target.x - this.at.x) < 6 && (settling ? this.at.y >= home.y - 1 : Math.abs(target.y - this.at.y) < 10 && Math.hypot(this.velocity.x, this.velocity.y) < 140)
    if (settling && hit) this.land(home)
    else if (hit) this.enter("settling")
  }

  private curveAt(t: number): Vec2 {
    const [h00, h10, h01, h11] = [2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t, 3 * t ** 2 - 2 * t ** 3, t ** 3 - t ** 2]
    return {
      x: h00 * this.from.x + h10 * this.leave.x + h01 * this.goal.x + h11 * this.arrive.x,
      y: h00 * this.from.y + h10 * this.leave.y + h01 * this.goal.y + h11 * this.arrive.y,
    }
  }

  private startCurve(goal: Vec2, duration: number): void {
    this.from = this.at; this.goal = goal; this.startedAt = this.time; this.duration = duration
  }

  private aimGlide(): void {
    const { width } = this.world.size()
    const { goal, from, duration, velocity } = this
    for (let s = 1; s > 0.05; s *= 0.82) {
      this.leave = { x: velocity.x * duration * s, y: clamp(velocity.y * duration, -1400, goal.y - from.y) * s }
      const dir = Math.sign(goal.x - from.x - this.leave.x * 0.3) || 1
      this.arrive = { x: dir * 190 * duration * s, y: 0.9 * (goal.y - from.y) * s }
      if (Array.from({ length: 25 }, (_, i) => this.curveAt(i / 25)).every(({ x, y }) => x > 34 && x < Math.max(width - 34, goal.x + 1) && y > Math.min(72, from.y - 1) && y <= goal.y + 1)) return
    }
  }

  private followCurve(home: Vec2, dt: number): void {
    const k = expLerp(8, dt)
    this.goal = { x: this.goal.x + (home.x - this.goal.x) * k, y: this.goal.y + (home.y - this.goal.y) * k }
    const t = (this.progress = clamp((this.time - this.startedAt) / this.duration, 0, 1))
    const prev = this.at
    this.at = this.gear === "hop"
      ? { x: this.from.x + (this.goal.x - this.from.x) * t, y: this.from.y + (this.goal.y - this.from.y) * t * t - 52 * t * (1 - t) }
      : this.inWindow(this.curveAt(this.gear === "wingsuit" ? 1 - (1 - t) ** 1.25 : t))
    this.velocity = { x: (this.at.x - prev.x) / Math.max(dt, 0.001), y: (this.at.y - prev.y) / Math.max(dt, 0.001) }
    if (t === 1) this.land(home)
  }

  private swing(home: Vec2, dt: number): void {
    if (this.phase === "landed") return
    let target = clamp(-this.velocity.x * 0.009, -4, 4)
    if (this.gear === "parachute" && this.phase !== "falling") {
      target = clamp(-this.velocity.x * 0.006, -3, 3) + Math.sin(this.time * 3.4) * 2.4 * clamp((home.y - this.at.y) / 90, 0, 1)
    }
    this.leanVel += ((target - this.lean) * 130 - this.leanVel * 9) * dt
    this.lean += this.leanVel * dt
  }

  private puff(pos: Vec2, vel: Vec2, life: number): void {
    this.puffs.push({ x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, life, age: 0 })
  }

  private drift(dt: number): void {
    if (this.gear === "jetpack" && this.phase !== "carried" && this.phase !== "landed" && this.time - this.lastPuffAt > 1 / 36) {
      this.lastPuffAt = this.time
      for (const s of [-1, 1]) this.puff({ x: this.at.x + s * 11 * PIXEL_SCALE, y: this.at.y + 8 }, { x: s * 8, y: 70 }, 0.28)
    }
    const drag = Math.exp(-6 * dt)
    for (const p of this.puffs) { p.age += dt; p.vx *= drag; p.vy *= drag; p.x += p.vx * dt; p.y += p.vy * dt }
    this.puffs = this.puffs.filter((p) => p.age < p.life)
  }
}

function drawEyes(rect: RectFn, expr: EyeExpr, cx: number, y: number): void {
  for (const x of [cx - 6, cx + 4]) {
    if (expr === "open") rect(C.eye, x, y, 2, 2)
    else if (expr === "wide") rect(C.eye, x, y - 1, 2, 3)
    else if (expr === "shut") rect(C.eye, x, y + 1, 2, 1)
    else { rect(C.eye, x - 1, y + 1, 1, 1); rect(C.eye, x, y, 2, 1); rect(C.eye, x + 2, y + 1, 1, 1) }
  }
}

function drawBody(rect: RectFn, armY: number, legs: [number, number, number, number]): void {
  const armH = armY < -16 ? 6 : 4
  rect(C.body, -8, -16, 16, 12); rect(C.body, -12, armY, 4, armH); rect(C.body, 8, armY, 4, armH)
  ;[-8, -4, 2, 6].forEach((x, i) => rect(C.body, x, -4, 2, legs[i]!))
}

function drawCanopy(rect: RectFn, cx: number, topY: number, r: number, h: number): void {
  for (const stripe of [false, true]) {
    for (let row = 0; row < h; row++) {
      const halfW = Math.round(r * Math.sqrt(1 - ((h - 1 - row) / h) ** 2))
      const segW = (2 * halfW) / 5
      for (const seg of stripe ? [1, 3] : [0]) {
        const s = Math.round(seg * segW)
        const e = stripe ? Math.round((seg + 1) * segW) : 2 * halfW
        rect(stripe ? C.cream : C.chute, cx - halfW + s, topY + row, e - s, 1)
      }
    }
  }
}

function drawParachute(rect: RectFn, cx: number, open: number): void {
  const r = Math.max(3, Math.round(18 * open))
  for (const [top, hand] of [[1 - r, -11], [-Math.round(r * 0.35), -9], [Math.round(r * 0.35), 8], [r - 2, 10]] as const) {
    for (let i = 0; i <= 11; i++) rect(C.gray, Math.round(cx + top + ((hand - cx - top) * i) / 11), -31 + i, 1, 1)
  }
  const h = Math.round(12 * Math.min(1, 0.45 + open * 0.6))
  drawCanopy(rect, cx, -31 - h, r, h)
}

function drawJetpack(rect: RectFn, thrust: number, flick: number): void {
  for (const x of [-13, 9]) {
    rect(C.chute, x, -18, 4, 1); rect(C.gray, x, -17, 4, 11)
    rect(C.dark, x < 0 ? x : x + 3, -17, 1, 11); rect(C.dark, x + 1, -6, 2, 1)
    if (!thrust) continue
    const len = Math.round(thrust * 8) + flick
    rect(C.flameIn, x + 1, -5, 2, len)
    rect(C.flameOut, x + 3 * (1 - flick), -5, 1, Math.ceil(len / 2))
    rect(C.flameOut, x + 1 + flick, len - 5, 1, 2)
  }
}

function drawWings(rect: RectFn, span: number, lift: number, ripple: number): void {
  for (const color of [C.chute, C.cream, C.body]) {
    for (let x = 8; x < 8 + span; x++) {
      if (color === C.cream && (x + 3) % 7 > 2) continue
      const u = (x - 8) / 15
      const top = Math.round(-15 - lift * u)
      const bottom = Math.round(-4 - 9 * Math.sqrt(u)) - +(x % 5 === ripple)
      for (const sx of [x, -x - 1]) rect(color, sx, top, 1, color === C.body ? 2 : Math.max(2, bottom - top))
    }
  }
}

function drawGoggles(rect: RectFn, topY: number): void {
  rect(C.dark, -8, topY + 1, 16, 1)
  for (const x of [-7, 1]) { rect(C.dark, x, topY, 6, 3); rect(C.lens, x + 1, topY + 1, 4, 1) }
}

function drawWingsuitFlight(rect: RectFn, f: ClawdFlight): void {
  const flaring = f.progress > 0.84
  const bank = flaring ? 0 : clamp(f.velocity.x / 90, -6, 6)
  const banked: RectFn = (color, x, y, w, h) => {
    for (let cx = x; cx < x + w; cx++) {
      const dy = Math.round(bank * (Math.max(0, Math.abs(cx + 0.5) - 8) / 15)) * Math.sign(cx + 0.5)
      rect(color, cx, y + dy - (flaring ? 2 : 0), 1, h)
    }
  }
  drawWings(banked, Math.min(15, 5 + 5 * tick12(f.phaseTime)), flaring ? 7 : 4, tick12(f.time) % 2)
  for (let row = 0; row < 5; row++) {
    const gap = Math.max(0, row - 1), half = Math.floor(row / 2)
    banked(C.chute, -7 - half, row - 4, 7 - gap + half, 1)
    banked(C.chute, gap, row - 4, 7 - gap + half, 1)
  }
  banked(C.body, -8, -16, 16, 12); banked(C.belly, -8, -5, 16, 1)
  banked(C.body, -10, -1, 3, 3); banked(C.body, 7, -1, 3, 3); banked(C.dark, -8, -14, 16, 1)
  const look = clamp(Math.round(f.velocity.x / 300), -1, 1)
  for (const x of [-7, 1]) { banked(C.dark, x, -15, 6, 4); banked(C.lens, x + 1, -14, 4, 2); banked(C.eye, x + 2 + look, -14, 2, 2) }
}

function drawAirborne(rect: RectFn, f: ClawdFlight): void {
  const { gear, phase, velocity } = f
  const frame = tick12(f.time)
  const lean = Math.round(f.lean)
  const sheared: RectFn = (color, x, y, w, h) => {
    for (let row = 0; row < h; row++) {
      rect(color, x + Math.round(lean * clamp(Math.floor((y + row + 16) / 4) / 3, 0, 1)), y + row, w, 1)
    }
  }
  const look = clamp(Math.round(velocity.x / 350), -1, 1)
  const eyeLean = Math.round(lean / 8)
  if (phase === "carried") {
    const fast = Math.abs(velocity.x) + Math.abs(velocity.y) > 120
    const kick = fast || frame % 14 < 2
    const alt = frame % 2
    drawBody(sheared, fast ? [-12, -19][alt]! : -12, kick ? (alt === 0 ? [5, 3, 5, 3] : [3, 5, 3, 5]) : [4, 5, 5, 4])
    drawEyes(rect, fast ? "wide" : "open", eyeLean + look, -14)
  } else if (gear === "jetpack") {
    drawJetpack(sheared, f.thrust, frame % 2)
    drawBody(sheared, -12, phase === "starting" ? [1, 1, 1, 1] : [3, 3, 3, 3])
    drawEyes(rect, phase === "starting" ? "wide" : "open", eyeLean + look, -14)
  } else if (gear === "parachute" && phase !== "falling") {
    drawParachute(rect, -lean, phase === "starting" ? ([0.25, 0.55, 1.08][tick12(f.phaseTime)] ?? 1) : 1)
    drawBody(sheared, -20, frame % 8 < 4 ? [4, 3, 4, 3] : [3, 4, 3, 4])
    drawEyes(rect, phase === "starting" ? "wide" : "happy", eyeLean, -14)
  } else {
    drawBody(sheared, [-18, -20][frame % 2]!, [3, 4, 4, 3])
    drawEyes(rect, "wide", eyeLean + look, -14)
  }
}

function drawLanded(rect: RectFn, f: ClawdFlight): void {
  const { gear } = f
  const frame = tick12(f.phaseTime)
  const drawCollapsed = () => drawCanopy(rect, -7 * Math.max(0, frame - 3), [-34, -25, -22, -21, -17, -10, -3][frame]!, [18, 17, 14, 14, 15, 16, 17][frame]!, [9, 9, 8, 7, 6, 4, 3][frame]!)
  const hasChute = gear === "parachute" && frame < 7
  const frontChute = hasChute && frame < 4
  if (hasChute && !frontChute) drawCollapsed()
  if (gear === "jetpack" && frame < 3) drawJetpack((c, x, y, w, h) => rect(c, x - Math.sign(x) * 3 * frame, y + [4, 3, 0][frame]!, w, h), 0, 0)
  if (frame < 2) {
    const sq = 3 - frame
    if (gear === "wingsuit") drawWings((c, x, y, w, h) => rect(c, x, y + sq, w, h), [9, 4][frame]!, 0, 0)
    rect(C.body, -9, sq - 15, 18, 13 - sq); rect(C.body, -13, sq - 11, 4, 4); rect(C.body, 9, sq - 11, 4, 4)
    for (const x of [-9, -4, 2, 7]) rect(C.body, x, -2, 2, 2)
    drawEyes(rect, "shut", 0, sq - 13)
  } else {
    const idx = frame - (gear === "parachute" ? 4 : 2)
    const cheer = idx >= 0 && idx < 5
    const bounce = [2, 3, 2][idx] ?? 0
    const lifted: RectFn = (c, x, y, w, h) => rect(c, x, y - bounce, w, h)
    drawBody(lifted, cheer ? -20 : -12, [4, 4, 4, 4])
    drawEyes(lifted, frontChute ? "wide" : cheer ? "happy" : "open", 0, frontChute ? -12 : -14)
    if (gear === "wingsuit" && cheer) drawGoggles(lifted, -18)
  }
  if (frontChute) drawCollapsed()
}

function renderFlight(ctx: CanvasRenderingContext2D, f: ClawdFlight): void {
  let path: Path2D | undefined
  let color = ""
  const flush = () => { if (path) { ctx.fillStyle = color; ctx.fill(path); path = undefined } }
  const rect: RectFn = (c, x, y, w, h) => { if (c !== color) { flush(); color = c } (path ??= new Path2D()).rect(x, y, w, h) }
  for (const p of f.puffs) {
    const s = 3 - Math.floor((p.age / p.life) * 3)
    rect(C.gray, Math.round((p.x - f.at.x) / PIXEL_SCALE - s / 2), Math.round((p.y - f.at.y) / PIXEL_SCALE - s / 2), s, s)
    flush()
  }
  ctx.globalAlpha = 1
  if (f.phase === "landed") drawLanded(rect, f)
  else if (f.phase === "flying" && f.gear === "wingsuit") drawWingsuitFlight(rect, f)
  else drawAirborne(rect, f)
  flush()
}

export interface DragClawdOptions { box: HTMLElement; onLift: () => void; onLand: () => void }

export function dragClawd(downEvent: PointerEvent, { box, onLift, onLand }: DragClawdOptions): () => void {
  const win = box.ownerDocument.defaultView
  const canvas = win?.document.createElement("canvas")
  const ctx = canvas?.getContext("2d")
  if (!win || !canvas || !ctx) return () => undefined

  const doc = win.document
  const host = doc.createElement("div")
  const hitArea = doc.createElement("div")
  const getHome = (): Vec2 => { const r = box.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom } }

  let flight: ClawdFlight | undefined
  let rafId = 0
  let stopSession: (() => void) | undefined

  const cleanup = () => {
    stopSession?.()
    win.cancelAnimationFrame(rafId)
    host.remove()
    if (flight) { flight = undefined; onLand() }
  }

  const draw = (f: ClawdFlight) => {
    const dpr = win.devicePixelRatio || 1
    const snapX = Math.floor(f.at.x * dpr), snapY = Math.floor(f.at.y * dpr)
    const w = Math.round(CANVAS.w * dpr), h = Math.round(CANVAS.h * dpr)
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h) }
    ctx.translate(CANVAS.feetX * dpr + f.at.x * dpr - snapX, CANVAS.feetY * dpr + f.at.y * dpr - snapY)
    ctx.scale(PIXEL_SCALE * dpr, PIXEL_SCALE * dpr)
    renderFlight(ctx, f)
    const active = f.phase === "starting" || f.phase === "flying"
    const halfHit = active && f.gear === "wingsuit" ? 34 : 18
    hitArea.style.left = `${CANVAS.feetX - halfHit}px`
    hitArea.style.width = `${halfHit * 2}px`
    hitArea.style.height = active && f.gear === "parachute" ? "66px" : "28px"
    host.style.transform = `translate(${snapX / dpr - CANVAS.feetX}px, ${snapY / dpr - CANVAS.feetY}px)`
  }

  const launch = (): ClawdFlight => {
    const f = new ClawdFlight(getHome(), { home: getHome, size: () => ({ width: win.innerWidth, height: win.innerHeight }) })
    let lastTime = win.performance.now(), lastKey = ""
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000)
      const steps = Math.ceil(dt / (1 / 120))
      for (let i = 0; i < steps; i++) f.step(dt / steps)
      lastTime = now
      if (!(box.getBoundingClientRect().width > 0 && (f.phase === "carried" || doc.hasFocus())) || f.isHome) {
        flight = undefined; flushSync(onLand); cleanup(); return
      }
      const key = `${Math.floor(f.time * 12)} ${f.at.x} ${f.at.y}`
      if (key !== lastKey) { lastKey = key; draw(f) }
      rafId = win.requestAnimationFrame(tick)
    }
    host.ariaHidden = "true"
    host.style.cssText = "position:fixed;inset:0 auto auto 0;z-index:99;pointer-events:none"
    canvas.style.cssText = `display:block;width:${CANVAS.w}px;height:${CANVAS.h}px`
    hitArea.style.cssText = `position:absolute;bottom:${CANVAS.h - CANVAS.feetY - 2}px;pointer-events:auto;touch-action:none;cursor:grab`
    host.append(canvas, hitArea); doc.body.append(host)
    draw(f); rafId = win.requestAnimationFrame(tick); flushSync(onLift)
    return f
  }

  const beginDrag = (startEvt: PointerEvent) => {
    stopSession?.()
    const origin = flight?.at ?? getHome()
    flight?.carry(origin, ZERO)
    let trail: PointerEvent[] = [startEvt]
    const velocityAt = (nowTs: number): Vec2 => {
      trail = trail.filter(({ timeStamp }) => nowTs - timeStamp < 90)
      const first = trail[0], last = trail[trail.length - 1]
      if (!first || !last || first === last) return ZERO
      const dt = Math.max(16, last.timeStamp - first.timeStamp) / 1000
      return { x: (last.clientX - first.clientX) / dt, y: (last.clientY - first.clientY) / dt }
    }
    const release = (vel: Vec2) => { stopSession?.(); flight?.release(vel) }

    let cursorStyle: HTMLStyleElement | null = null
    let lossTimer: ReturnType<typeof setTimeout> | undefined
    let lostButton = false
    const ac = new AbortController()
    const { signal } = ac
    stopSession = () => {
      stopSession = undefined; ac.abort(); cursorStyle?.remove(); cursorStyle = null
      if (lossTimer !== undefined) clearTimeout(lossTimer)
    }

    doc.addEventListener("pointermove", (ev) => {
      if (ev.pointerType !== "mouse" && ev.pointerType !== startEvt.pointerType) return
      if (lossTimer === undefined) { if (!(ev.buttons & 1)) lossTimer = setTimeout(() => release(ZERO), 200) }
      else lostButton = true
    }, { signal })

    const onPtr = (type: "pointermove" | "pointerup" | "pointercancel", fn: (ev: PointerEvent) => void) =>
      win.addEventListener(type, (ev) => { if (ev.pointerId === startEvt.pointerId) fn(ev) }, { signal })

    onPtr("pointermove", (ev) => {
      const dx = ev.clientX - startEvt.clientX, dy = ev.clientY - startEvt.clientY
      if (lostButton || (!flight && Math.hypot(dx, dy) < 4)) return
      flight ??= launch()
      if (!cursorStyle) {
        cursorStyle = doc.createElement("style")
        cursorStyle.textContent = "*, *::before, *::after { cursor: grabbing !important; user-select: none !important; }"
        doc.head.appendChild(cursorStyle)
      }
      trail.push(ev)
      flight.carry({ x: origin.x + dx, y: origin.y + dy }, velocityAt(ev.timeStamp))
    })
    onPtr("pointerup", (ev) => release(velocityAt(ev.timeStamp)))
    onPtr("pointercancel", () => release(ZERO))
    win.addEventListener("keydown", ({ key }) => { if (key === "Escape") release(ZERO) }, { signal })
  }

  hitArea.addEventListener("pointerdown", (ev) => { if (ev.button === 0) beginDrag(ev) })
  hitArea.addEventListener("mousedown", (ev) => ev.preventDefault())
  beginDrag(downEvent)
  return cleanup
}
