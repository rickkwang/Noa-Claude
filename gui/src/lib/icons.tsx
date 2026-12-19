// Central icon mapping: 16px glyphs (glyphs.ts) and full-viewBox vector icons (vectorIcons.ts),
// exported under standard icon names so call sites are unchanged.
// To swap a shape, change its mapping here only.
import type { CSSProperties } from 'react';
import { GLYPHS } from './glyphs';
import { iconImage, PIXEL_ICONS, pixelMarkup, pixelTransform } from './pixelIcons';
import { vectorIcons, type VectorIconName } from './vectorIcons';

// Shared icon size tiers (md is 18px to match the tighter 16px-viewBox optical fill of our SVG glyphs):
// - xs (12px): micro badges, chip dismiss buttons, compact disclosure chevrons
// - sm (16px): default for menus, lists, settings, search inputs, inline buttons
// - md (18px): titlebar actions, primary composer buttons, feature tiles, modal close
// - lg (24px) / xl (28px) / xxl (32px): preview placeholders and empty states
export const ICON_SIZES = {
  xs: 12,
  sm: 16,
  md: 18,
  lg: 24,
  xl: 28,
  xxl: 32,
} as const

export type IconSize = keyof typeof ICON_SIZES

const ICON_SIZE_STEPS = Object.values(ICON_SIZES)

export function resolveIconSize(size: IconSize | number = "sm"): number {
  if (typeof size === "string") return ICON_SIZES[size]
  if (size < ICON_SIZES.xs || size > ICON_SIZES.xxl) return size
  if (size > ICON_SIZES.xs && size < ICON_SIZES.sm) return ICON_SIZES.sm
  let closest: number = ICON_SIZES.xs
  let bestDist = Infinity
  for (const step of ICON_SIZE_STEPS) {
    const dist = Math.abs(step - size)
    if (dist <= bestDist) {
      bestDist = dist
      closest = step
    }
  }
  return closest
}

type IconProps = { size?: IconSize; className?: string; style?: CSSProperties };

// Both drawings of an icon, the System 7 one first. React re-parses innerHTML whenever this object's identity changes,
// so each icon builds it once per size.
function iconHtml(name: string, body: string, box: number, smallPixel?: boolean) {
  const bySize = new Map<number, { __html: string }>();
  return (size: number) => {
    let html = bySize.get(size);
    if (!html) bySize.set(size, html = { __html: pixelMarkup(name, size, box, smallPixel) + body });
    return html;
  };
}

// The System 7 drawing for an icon written as JSX; it goes first inside the <svg>.
export function PixelIcon({ name, size = "sm", box = 16, small }: { name: string; size?: IconSize | number; box?: number; small?: boolean }) {
  const px = resolveIconSize(size);
  const image = small ? undefined : iconImage(name, px, box);
  return <>
    {image && <image className="noa-pixel-icon" {...image} />}
    <path className="noa-pixel-icon" fill="currentColor" stroke="none" transform={pixelTransform(px, box, small)} d={PIXEL_ICONS[name]} />
  </>;
}

// Vector icons carry their own viewBox; the size defaults to sm (16px) to match the glyphs.
function vectorIcon(name: VectorIconName, pixel: string = name, smallPixel?: boolean) {
  const { viewBox, body } = vectorIcons[name];
  const html = iconHtml(pixel, body, Number(viewBox.split(' ')[2]), smallPixel);
  return function VectorGlyph({ size = "sm", className, style }: IconProps) {
    const px = resolveIconSize(size);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={px}
        height={px}
        viewBox={viewBox}
        fill="currentColor"
        className={className}
        style={style}
        aria-hidden="true"
        dangerouslySetInnerHTML={html(px)}
      />
    );
  };
}

// Glyphs are filled 16px artwork, so stroke props don't apply.
function glyph(name: string, mirrored = false, pixel = name) {
  const html = iconHtml(pixel, GLYPHS[name]!, 16);
  return function GlyphIcon({ size = "sm", className, style }: IconProps) {
    const px = resolveIconSize(size);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={px}
        height={px}
        viewBox="0 0 16 16"
        fill="currentColor"
        className={className}
        style={mirrored ? { transform: "scaleX(-1)", ...style } : style}
        aria-hidden="true"
        dangerouslySetInnerHTML={html(px)}
      />
    );
  };
}

export const AlertTriangle = glyph("exclamation-mark-triangle");
export const TextWrap = glyph("text-wrap");
export const TextOverflow = glyph("text-overflow");
export const ArrowUpDown = glyph("arrow-down-arrow-up");
export const Worktree = glyph("arrow-branch");
export const ArrowDown = glyph("arrow-down-md");
export const ArrowLeft = glyph("arrow-left-md");
export const ArrowRight = glyph("arrow-right-md");
export const Brain = vectorIcon("brain");
export const Clock = vectorIcon("clock");
export const SidebarSearch = vectorIcon("sidebar-search");
export const SidebarLibrary = vectorIcon("sidebar-library", "book-open");
export const SidebarBriefings = vectorIcon("sidebar-briefings");
export const SidebarCompose = vectorIcon("sidebar-compose");
export const CalendarCheck = vectorIcon("calendar-check");
export const SidebarSchedule = vectorIcon("sidebar-schedule", "calendar-check");
export const SidebarSliders = vectorIcon("sidebar-sliders");
export const Queue = vectorIcon("queue");
export const Steer = vectorIcon("steer");
export const BookOpen = glyph("book-open");
export const Bookmark = glyph("bookmark");
export const BookmarkFilled = glyph("bookmark-fill");
export const Check = glyph("checkmark-md");
export const CheckCircle2 = glyph("checkmark-circle");
export const ChevronDown = glyph("chevron-down-md");
export const ChevronLeft = glyph("chevron-left-md");
export const ChevronRight = glyph("chevron-right-md");
export const ChevronsUpDown = vectorIcon("arrow-up-arrow-down");
export const ChevronUp = glyph("chevron-up-md");
export const Edit2 = glyph("pencil");
export const Copy = glyph("square-on-square");
export const Download = glyph("arrow-down-line-horizontal");
export const ExternalLink = glyph("open-link");
export const Globe = vectorIcon("globe");
export const ArrowUpRight = glyph("arrow-up-right-md");
export const Expand = vectorIcon("arrows-expand");
export const Eye = glyph("eye");
export function EyeOff({ size = "sm", className, style }: IconProps) {
  const px = resolveIconSize(size);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={px}
      height={px}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <PixelIcon name="eye-off" size={px} />
      <path d="M6.59 6.59a2 2 0 0 0 2.82 2.82" />
      <path d="M10.73 10.73A6.8 6.8 0 0 1 8 11.33C4.8 11.33 2.4 8.9 1.33 8a11.3 11.3 0 0 1 2.75-2.88" />
      <path d="M6.4 4.82A6.5 6.5 0 0 1 8 4.67c3.2 0 5.6 2.43 6.67 3.33-.44.38-1.15 1.07-2.06 1.72" />
      <path d="M2 2l12 12" />
    </svg>
  );
}
export const FileText = glyph("document-text");
export const FileTypescript = glyph("file-ts");
export const FileReact = glyph("file-react");
export const FileJavascript = glyph("file-js");
export const FileJson = glyph("file-json");
export const FileMarkdown = glyph("file-markdown");
export const FileCss = glyph("file-css");
export const FileHtml = glyph("file-html");
export const FilePython = glyph("file-python");
export const Photo = glyph("photo");
export const ListDetails = vectorIcon("list-bullet");
export const PanelBottom = vectorIcon("dock");
export const Filter = glyph("filter");
export const Folder = vectorIcon("folder");
export const FolderOpen = vectorIcon("folder-open", "sidebar-folder-open");
export const FolderPlus = vectorIcon("folder-plus", "folder-badge-plus");
export const GitBranch = glyph("branch");
export const Code = glyph("code");
export const Cloud = glyph("cloud");
export const Terminal = glyph("terminal");
export const Tool = glyph("wrench");
// The note rail toggle: a stack of cards, since the rail holds more than the calendar.
export const List = glyph("list-bullet", false, "hooks");
export const Loader2 = glyph("spinner-quarter-graded");
export const MoreHorizontal = glyph("ellipsis-horizontal");
// The graph's "hide isolated nodes" toggle: linked nodes.
export const Palette = glyph("paint-palette");
// Sidebar toggles: the open state shows the panel divider, the closed state a filled panel bar. The right toggle mirrors them.
export const SidebarOpen = vectorIcon("sidebar-open-16");
export const SidebarClosed = vectorIcon("sidebar-closed-16");
// Only a left sidebar glyph exists; the right panel toggle is its mirror.
export const PanelRight = glyph("sidebar", true);
export const Plug = glyph("plugin");
export const Plus = glyph("plus-md");
export const PlusMinus = glyph("plus-minus-square");
export const RefreshCcw = glyph("arrows-clockwise-rotate-lg");
export const RotateCcw = glyph("arrow-rotate-counterclockwise");
export const Search = glyph("magnifying-glass-md");
export const MessageCircle = vectorIcon("chat-bubble");
export const Gauge = vectorIcon("gauge");
export const Keyboard = glyph("keyboard");
export const Settings = glyph("gear");
export const SlidersHorizontal = glyph("sliders");
export const SquarePen = glyph("square-and-pencil");
export const Stop = glyph("stop-fill");
export const Trash2 = glyph("trash");
export const User = glyph("person");
export const Users = glyph("person-2");
export const X = glyph("xmark-md");
// The right and bottom panels' tools: their tabs, the new-tab menu and the empty panel.
export const PaneChanges = vectorIcon("pane-changes");
export const PaneThreads = vectorIcon("pane-threads");
export const PaneTerminal = vectorIcon("pane-terminal");
export const PaneBrowser = vectorIcon("pane-browser");
export const PaneSideChat = vectorIcon("pane-side-chat");
export const TitlebarChats = vectorIcon("pane-side-chat", "pane-side-chat", true);
export const PaneSubagents = vectorIcon("pane-subagents");
