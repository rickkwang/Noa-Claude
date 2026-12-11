import type { ThemeFontFace } from '../types';

export interface LocalFontFamily {
  family: string;
  faces: ThemeFontFace[];
  /** Every face shares an advance width, measured with the canvas; the code font list only offers these. */
  monospaced: boolean;
}

type FontDataLike = {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
};

type QueryLocalFonts = () => Promise<FontDataLike[]>;

let familiesPromise: Promise<LocalFontFamily[]> | undefined;
let cachedFamilies: LocalFontFamily[] | undefined;

function queryLocalFonts(): QueryLocalFonts | undefined {
  return (window as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts;
}

/** Returns already-loaded font families synchronously so reopening Settings renders with zero delay. */
export function getCachedFontFamilies(): LocalFontFamily[] | undefined {
  return cachedFamilies;
}

/** Clears cached local font families (used by tests). */
export function resetLocalFontsCache(): void {
  familiesPromise = undefined;
  cachedFamilies = undefined;
}

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Enumerates installed font families and their faces. The API only exists in the desktop shell. */
export function loadFontFamilies(): Promise<LocalFontFamily[]> {
  if (cachedFamilies) return Promise.resolve(cachedFamilies);
  familiesPromise ??= (async () => {
    const query = queryLocalFonts();
    if (!query) {
      cachedFamilies = [];
      return cachedFamilies;
    }
    try {
      const fonts = await query();
      const grouped = new Map<string, ThemeFontFace[]>();
      for (const font of fonts) {
        const faces = grouped.get(font.family) ?? [];
        faces.push({ family: font.family, fullName: font.fullName, postscriptName: font.postscriptName, style: font.style });
        grouped.set(font.family, faces);
      }
      const result: LocalFontFamily[] = [];
      const entries = [...grouped.entries()];
      let sliceStart = performance.now();
      for (let i = 0; i < entries.length; i++) {
        const [family, faces] = entries[i]!;
        result.push({ family, faces: faces.sort(byFaceWeight), monospaced: isMonospacedFamily(family) });
        if (i + 1 < entries.length && performance.now() - sliceStart >= 6) {
          await yieldToMain();
          sliceStart = performance.now();
        }
      }
      result.sort((a, b) => a.family.localeCompare(b.family));
      cachedFamilies = result;
      return result;
    } catch {
      // Allow a later open to retry transient queryLocalFonts failures instead of pinning an empty list.
      familiesPromise = undefined;
      return [];
    }
  })();
  return familiesPromise;
}

/** Synthetic family for one selected face, so the exact face renders instead of the family default. */
export function faceFamilyName(face: ThemeFontFace): string {
  return `noa-face-${face.postscriptName.replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

/**
 * Declares a selected face through the platform's own `local()` lookup: no font file needs loading, and
 * it works before any user gesture. Full name resolves on macOS; the PostScript name is the fallback.
 */
export function faceFontFaceRule(face: ThemeFontFace): string {
  const family = quoteFamily(faceFamilyName(face));
  const sources = (names: string[]) => names.filter(Boolean).map((name) => `local(${quoteFamily(name)})`).join(', ');
  // Bold text takes the family's own heavier faces; with the selected face alone the browser smears it
  // into a fake bold. A weight none of these names resolve falls through to the family itself, next in the stack.
  const prefix = face.postscriptName.split('-')[0];
  const heavier = (styles: string[]) => sources(styles.flatMap((style) => [`${face.family} ${style}`, `${prefix}-${style}`]));
  const rules = [`@font-face { font-family: ${family}; src: ${sources([face.fullName, face.postscriptName])}; font-weight: 400; font-style: normal; }`];
  // A face already semibold or heavier, or slanted, keeps the synthesized bold so bold text still stands out and keeps its slant.
  if (!/semi|demi|bold|black|heavy|italic|oblique/i.test(faceStyle(face))) rules.push(
    `@font-face { font-family: ${family}; src: ${heavier(['Semibold', 'SemiBold', 'Demibold', 'Bold'])}; font-weight: 600; font-style: normal; }`,
    `@font-face { font-family: ${family}; src: ${heavier(['Bold', 'Semibold', 'SemiBold'])}; font-weight: 700; font-style: normal; }`,
  );
  return rules.join('\n      ');
}

const FACE_ORDER = ['thin', 'ultralight', 'extralight', 'light', 'regular', 'normal', 'book', 'medium', 'semibold', 'demibold', 'bold', 'extrabold', 'ultrabold', 'black', 'heavy'];

/** Light to heavy, upright before italic: the platform returns faces in no particular order. */
function byFaceWeight(a: ThemeFontFace, b: ThemeFontFace): number {
  return faceRank(a) - faceRank(b) || a.fullName.localeCompare(b.fullName);
}

/** The face's style name: the font's own `style` when recorded, else what follows the family in its full name. */
export function faceStyle(face: ThemeFontFace): string {
  if (face.style?.trim()) return face.style.trim();
  const suffix = face.fullName.toLowerCase().startsWith(face.family.toLowerCase())
    ? face.fullName.slice(face.family.length).trim()
    : face.fullName;
  return suffix || 'Regular';
}

/** The upright default face: a family's regular is often not named "Regular" (Helvetica Neue's is just "Helvetica Neue"). */
export function isRegularFace(face: ThemeFontFace): boolean {
  return /^(regular|normal|roman|book)$/i.test(faceStyle(face));
}

function faceRank(face: ThemeFontFace): number {
  const style = faceStyle(face).toLowerCase();
  const weight = FACE_ORDER.findIndex((name) => style.includes(name));
  return (weight < 0 ? 4 : weight) * 2 + (/italic|oblique/.test(style) ? 1 : 0);
}

let probeContext: CanvasRenderingContext2D | null | undefined;

/** One context for every family: creating a canvas per family made the scan about forty times slower. */
function isMonospacedFamily(family: string): boolean {
  probeContext ??= document.createElement('canvas').getContext('2d');
  const context = probeContext;
  if (!context) return false;
  context.font = `16px ${quoteFamily(family)}`;
  const width = (text: string) => context.measureText(text).width;
  const wide = width('MMMMMMMMMM');
  if (Math.abs(width('iiiiiiiiii') - wide) >= 0.5) return false;
  return Math.abs(width('0000000000') - wide) < 0.5;
}

/** Family names reach CSS through a style element; quote to keep punctuation from ending the declaration. */
export function quoteFamily(family: string): string {
  return `"${family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
