// The animated avatar shown over the conversation, kept in `<config dir>/avatar` and imported from Muse.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { getClaudeConfigHomeDir } from "../../src/utils/envUtils"
import { mediaResponse } from "./workspace"

// Each clip Noa keeps, by the name Muse caches it under.
const CLIPS = {
  "idle.mp4": "avatar_video.mp4",
  "working.mp4": "avatar_video_working.mp4",
  "making_something.mp4": "avatar_video_making_something.mp4",
}
// The same clips on a black ground, which Muse caches only for some avatars.
const DARK_CLIPS = {
  "idle_dark.mp4": "avatar_video_default_dark.mp4",
  "working_dark.mp4": "avatar_video_working_dark.mp4",
  "making_something_dark.mp4": "avatar_video_making_something_dark.mp4",
}
const FILES = ["still.webp", "still_dark.webp", ...Object.keys(CLIPS), ...Object.keys(DARK_CLIPS)]

const avatarDir = () => join(getClaudeConfigHomeDir(), "avatar")

function museStill(): string | undefined {
  const dir = join(homedir(), "Library/Application Support/Hatch/AvatarCache")
  return ["webp", "png", "jpg", "jpeg"].map((extension) => join(dir, `avatar_image.${extension}`)).find((path) => existsSync(path))
}

// The dark still is not among those files: Muse's web view caches the still of the appearance it is showing.
function museDarkStill(): Buffer | undefined {
  try {
    const file = join(homedir(), "Library/Caches/com.meta.endo/HatchEmbedDurableCache/avatar-image.json")
    const { path, base64 } = JSON.parse(readFileSync(file, "utf8"))
    return path.endsWith("-darkmode.webp") ? Buffer.from(base64, "base64") : undefined
  } catch {
    return undefined
  }
}

// Muse gives the dark still only in its dark appearance, so one taken earlier stays while the avatar is the same.
function keptDarkStill(still: string): Buffer | undefined {
  const [current, dark] = ["still.webp", "still_dark.webp"].map((name) => join(avatarDir(), name)) as [string, string]
  return existsSync(current) && existsSync(dark) && readFileSync(current).equals(readFileSync(still)) ? readFileSync(dark) : undefined
}

function state() {
  const dir = avatarDir()
  return {
    museAvailable: !!museStill(),
    // Changes with every import, so the page can drop the media it has cached; null when there is no avatar.
    version: statSync(join(dir, "still.webp"), { throwIfNoEntry: false })?.mtimeMs ?? null,
    clips: Object.keys(CLIPS).filter((name) => existsSync(join(dir, name))).length,
    dark: Object.keys(DARK_CLIPS).every((name) => existsSync(join(dir, name))),
    darkStill: existsSync(join(dir, "still_dark.webp")),
  }
}

function remove() {
  for (const name of FILES) rmSync(join(avatarDir(), name), { force: true })
}

function importFromMuse() {
  const still = museStill()
  if (!still) throw new Error("No Muse avatar found. Create one in the Muse desktop app first.")
  const dir = avatarDir()
  mkdirSync(dir, { recursive: true })
  const files = Object.entries({ ...CLIPS, ...DARK_CLIPS, "still.webp": basename(still) })
    .map(([name, source]) => ({ from: join(dirname(still), source), to: join(dir, name) }))
    .filter(({ from }) => existsSync(from))
    .map(({ from, to }) => ({ to, write: (path: string) => copyFileSync(from, path) }))
  const darkStill = museDarkStill() ?? keptDarkStill(still)
  if (darkStill) files.push({ to: join(dir, "still_dark.webp"), write: (path) => writeFileSync(path, darkStill) })
  try {
    // Write everything before touching the current avatar, so a failed import leaves it as it was.
    for (const { to, write } of files) write(`${to}.tmp`)
    // A file the new avatar lacks must not be left over from the previous one.
    remove()
    for (const { to } of files) renameSync(`${to}.tmp`, to)
  } finally {
    for (const { to } of files) rmSync(`${to}.tmp`, { force: true })
  }
  utimesSync(join(dir, "still.webp"), new Date(), new Date())
}

/** `/api/avatar`: GET reports the avatar, POST imports the one Muse has cached, DELETE removes it. */
export function avatarRequest(method: string): Response {
  try {
    if (method === "POST") importFromMuse()
    else if (method === "DELETE") remove()
    else if (method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 })
    return Response.json(state())
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 })
  }
}

export async function avatarFile(request: Request, name: string): Promise<Response> {
  const dir = avatarDir()
  if (!FILES.includes(name) || !existsSync(join(dir, name)))
    return new Response("Not found", { status: 404 })
  return name.endsWith(".mp4") ? mediaResponse(dir, name, request) : new Response(Bun.file(join(dir, name)))
}
