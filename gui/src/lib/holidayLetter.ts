// What Clawd puts in the envelope: which letter, stamp and paper this opening gets, and what has been collected.
import type { StatsSummary } from "../api"
import { STAMPS } from "./letterArt"

const SIGNATURE = "Noa"

function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(`noa-agent.letter.${key}`) ?? "null") ?? fallback } catch { return fallback }
}

function write(key: string, value: unknown): void {
  try { localStorage.setItem(`noa-agent.letter.${key}`, JSON.stringify(value)) } catch { /* Storage unavailable. */ }
}

const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)]!

// Session counts arrive formatted, e.g. "1.2k".
function parseCount(text = ""): number {
  const scale = /k$/i.test(text) ? 1000 : /m$/i.test(text) ? 1_000_000 : 1
  return Math.round(parseFloat(text.replace(/,/g, "")) * scale) || 0
}

export const peakHourLabel = (hour: number | null | undefined) => hour == null ? "-" : `${hour}:00`

interface LetterContext { now: Date; stats?: StatsSummary; milestone?: number }
interface Letter { id: string; when?: (context: LetterContext) => boolean; lines: (context: LetterContext) => string[] }

export const isHoliday = (now: Date) => (now.getMonth() === 11 && now.getDate() >= 15) || (now.getMonth() === 0 && now.getDate() <= 5)

const LETTERS: Letter[] = [
  { id: "year", when: ({ now }) => isHoliday(now), lines: () => ["谢谢你这一年的陪伴。能参与你的工作，是我这一年里最好的部分。", "等不及想看你接下来做出什么了。"] },
  { id: "late", when: ({ now }) => now.getHours() < 5, lines: ({ now }) => [`现在是凌晨 ${now.getHours()} 点。我不劝你，只是提醒一下：床还在。`, "真要继续的话，我陪着。"] },
  { id: "friday", when: ({ now }) => now.getDay() === 5, lines: () => ["周五了。今天合并的东西，周一的你会感谢现在谨慎一点的你。", "收工愉快。"] },
  { id: "weekend", when: ({ now }) => now.getDay() === 0 || now.getDay() === 6, lines: () => ["周末还来找我，我很高兴。", "不过外面的世界也在营业，记得去看看。"] },
  { id: "peak", when: ({ stats }) => stats?.peakActivityHour != null, lines: ({ stats }) => [`我翻了翻记录：你最常在 ${peakHourLabel(stats!.peakActivityHour)} 左右干活。`, "那个钟点的你，大概最不好惹。"] },
  { id: "streak", when: ({ stats }) => (stats?.longestStreak ?? 0) >= 3, lines: ({ stats }) => [`你最长连续 ${stats!.longestStreak} 天都来了。`, "我数着呢，一天都没漏。"] },
  { id: "sessions", when: ({ stats }) => parseCount(stats?.totalSessions) >= 5, lines: ({ stats }) => [`我们已经一起开过 ${stats!.totalSessions} 个任务。`, "有些改得漂亮，有些改了又改回去。两种我都喜欢。"] },
  { id: "tokens", when: ({ stats }) => parseCount(stats?.totalTokens) > 0, lines: ({ stats }) => [`到今天为止，我们一共用掉了 ${stats!.totalTokens} 个 token。`, "希望大部分花在了刀刃上。"] },
  { id: "thumbs", lines: () => ["这封信是我自己叠的。没有拇指，叠了很久。", "请假装没看见那个折角。"] },
  { id: "bug", lines: () => ["那个还没找到原因的 bug，不是你笨，是它藏得好。", "喝口水，换个地方打日志。"] },
  { id: "small", lines: () => ["今天做成一件很小的事也算数。", "改一个名字、删十行代码，都算。"] },
]

export interface LetterEdition {
  id: string
  to: string
  title: string
  paragraphs: string[]
  stamp: string
  isNewStamp: boolean
  owned: string[]
  season: "winter" | "summer" | "coffee"
  // After the first reading the envelope gets on with it.
  quick: boolean
}

export function composeEdition({ name, now = new Date(), stats, milestone }: Partial<LetterContext> & { name?: string }): LetterEdition {
  const context = { now, stats, milestone }
  const last = read("last", "")
  // Records and occasions count double, so letters about this user come up more often than the general ones.
  const pool = LETTERS.filter((letter) => letter.id !== last && (letter.when?.(context) ?? true)).flatMap((letter) => letter.when ? [letter, letter] : [letter])
  const letter: Letter = milestone ? { id: "milestone", lines: () => [`任务满 ${milestone} 个了！`, "从第一个到现在，每一个我都在。下一个整数见。"] } : pick(pool)
  const owned = read<string[]>("stamps", [])
  const stamp = pick(STAMPS).id
  const month = now.getMonth()
  const season = isHoliday(now) ? "winter" : month >= 5 && month <= 7 ? "summer" : pick(["winter", "summer", "coffee"] as const)
  return {
    id: letter.id,
    to: name || "朋友",
    title: name ? `${name}，有你的信` : "有你的信",
    paragraphs: [name ? `亲爱的 ${name}：` : "亲爱的朋友：", ...letter.lines(context), SIGNATURE],
    stamp,
    isNewStamp: !owned.includes(stamp),
    owned: owned.includes(stamp) ? owned : [...owned, stamp],
    season,
    quick: read("seen", false),
  }
}

// Called once the letter is actually open, so closing early collects nothing.
export function collectEdition(edition: LetterEdition): void {
  write("last", edition.id)
  write("stamps", edition.owned)
  write("seen", true)
}

export const hasSeenLetter = () => read("seen", false)

export interface Delivery { key: string; milestone?: number }

const SPECIAL_DAYS = ["1-1", "5-20", "10-24", "12-24", "12-25", "12-31"]

// Days and task counts on which Clawd turns up already holding a letter.
export function pendingDelivery(now: Date, stats?: StatsSummary): Delivery | undefined {
  const reached = Math.floor((stats?.sessionCount ?? 0) / 100) * 100
  if (reached > read("milestone", 0)) return { key: `milestone-${reached}`, milestone: reached }
  if (!SPECIAL_DAYS.includes(`${now.getMonth() + 1}-${now.getDate()}`)) return
  const key = now.toDateString()
  return read("day", "") === key ? undefined : { key }
}

export function markDelivered(delivery: Delivery): void {
  if (delivery.milestone) write("milestone", delivery.milestone)
  else write("day", delivery.key)
}

// The frames play at 12 per second; each entry indexes LETTER_PIXELS.
export const LETTER_FRAME_MS = 1000 / 12
export const QUICK_SPEED = 1.35
export const LETTER_SEQUENCES = {
  arrives: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4, 4, 4, 4, 5, 5, 6, 7, 8, 9, 9, 10],
  holds: [10],
  // Pointed at while he waits with it.
  bounces: [7, 8, 9, 9, 10, 10, 10, 10, 10, 10],
  windsUp: [11, 12, 5, 5, 6, 7, 8],
  tosses: [13, 13, 13, 13, 13, 0],
} as const

export function prefersStillMotion(): boolean {
  return document.documentElement.dataset.reduceMotion === "true" || window.matchMedia("(prefers-reduced-motion: reduce)").matches
}
