export type PersonalBubblePresetId =
  | "peach"
  | "sky"
  | "sage"
  | "lavender"
  | "butter"
  | "ocean"
  | "graphite"

export interface PersonalBubblePalette {
  fill: string
  text: string
}

export interface PersonalBubblePreset {
  id: PersonalBubblePresetId
  label: string
  light: PersonalBubblePalette
  dark: PersonalBubblePalette
}

export const DEFAULT_PERSONAL_BUBBLE_PRESET: PersonalBubblePresetId = "peach"

export const PERSONAL_BUBBLE_PRESETS: readonly PersonalBubblePreset[] = [
  {
    id: "peach",
    label: "Peach",
    light: { fill: "#feceba", text: "#2c1810" },
    dark: { fill: "#59382b", text: "#fcece5" },
  },
  {
    id: "sky",
    label: "Mist",
    light: { fill: "#d6e6ff", text: "#1c2940" },
    dark: { fill: "#283b59", text: "#e6effc" },
  },
  {
    id: "sage",
    label: "Sage",
    light: { fill: "#d6ebd9", text: "#1d2e20" },
    dark: { fill: "#294231", text: "#e5f2e7" },
  },
  {
    id: "lavender",
    label: "Lavender",
    light: { fill: "#e5ddfb", text: "#27203b" },
    dark: { fill: "#3d3258", text: "#eee9fb" },
  },
  {
    id: "butter",
    label: "Butter",
    light: { fill: "#f6e8b8", text: "#2e2816" },
    dark: { fill: "#4d4324", text: "#f7f0d6" },
  },
  {
    id: "ocean",
    label: "Ocean",
    light: { fill: "#3566f0", text: "#ffffff" },
    dark: { fill: "#2f5bd8", text: "#ffffff" },
  },
  {
    id: "graphite",
    label: "Graphite",
    light: { fill: "#2b2b29", text: "#f7f7f5" },
    dark: { fill: "#3d3d3a", text: "#f4f4f2" },
  },
] as const

export function findPersonalBubblePreset(id?: string): PersonalBubblePreset {
  return PERSONAL_BUBBLE_PRESETS.find((preset) => preset.id === id) ?? PERSONAL_BUBBLE_PRESETS[0]!
}
