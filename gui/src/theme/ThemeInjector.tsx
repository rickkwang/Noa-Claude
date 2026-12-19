import { memo, useLayoutEffect } from 'react';
import { useIsDark } from '../hooks/useIsDark';
import { SYSTEM_DEFAULT_FONT, CONTENT_SAME_AS_UI, MONO_FONT_STACK, SERIF_FONT_STACK, resolveFontFamily } from '../lib/fontFamily';
import { faceFamilyName, faceFontFaceRule, quoteFamily } from '../lib/localFonts';
import { resolveCodeTheme } from '../lib/codeThemes';
import { activeContrast, CONTRAST_DEFAULTS, effectiveContrast, inkAlpha, mixRgb } from '../lib/contrast';
import { activeTranslucency, supportsSidebarTranslucency } from '../lib/translucency';
import {
  deriveSurfaces,
  hexToRgbTriplet,
  resolveChromeTheme,
  resolveCodeThemeId,
  resolveSemanticColors,
} from '../lib/themePalette';
import { findPersonalBubblePreset } from '../lib/personalBubbles';
import type { AppSettings, ThemeFontFace } from '../types';

interface ThemeInjectorProps {
  settings: AppSettings;
}

function ThemeInjector({ settings }: ThemeInjectorProps) {
  const isDark = useIsDark(settings.appearance.theme);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const variant = isDark ? 'dark' : 'light';
    const raw = activeContrast(settings.appearance, isDark);
    const contrast = effectiveContrast(raw, variant);
    const resolved = resolveChromeTheme(settings.appearance, isDark);
    const surfaces = deriveSurfaces(resolved, isDark, raw);
    const classic = resolved.presetId === 'system7';
    if (classic) surfaces.sidebarMaterial = '#e3e3e3';
    const ink = hexToRgbTriplet(resolved.ink);
    const surfaceRgb = hexToRgbTriplet(resolved.surface);
    const alpha = (value: number) => `rgba(${ink},${value})`;
    // Structural rules (titlebar, panel edges, separators) sit on the default border tier, as the reference's
    // `border-default` separators do; the lighter tier is kept for rules inside a card or list.
    const divider = alpha(isDark ? inkAlpha(0.03, 0.02, contrast) : inkAlpha(0.04, 0.02, contrast));
    const border = alpha(inkAlpha(0.06, 0.04, contrast));
    const textSecondary = alpha(inkAlpha(0.75, 0.1, contrast));
    const textTertiary = alpha(isDark ? inkAlpha(0.57, 0.13, contrast) : inkAlpha(0.6, 0.1, contrast));
    const borderStrong = alpha(isDark ? inkAlpha(0.12, 0.06, contrast) : inkAlpha(0.09, 0.06, contrast));
    // Ghost hover is the control surface's hover tier, which moves with contrast; the pressed tier is a
    // fixed 12%/16% wash, so it does not.
    const fillHover = alpha(isDark ? 0.06 + contrast * 0.03 : 0.04 + contrast * 0.03);
    // theme-bootstrap.js paints <html> opaque for the pre-React frame; once body and the shell
    // take over it must go, or it covers the native material under the translucent sidebar.
    root.style.removeProperty('background-color');
    root.style.colorScheme = variant;
    root.dataset.appearancePreset = resolved.presetId;
    root.style.setProperty('--bg-primary', surfaces.primary);
    // Page surface: the colour the old remap gave the literal #F9F9F7 classes, in both themes.
    root.style.setProperty('--surface-page', 'var(--bg-primary)');
    // Light ink for text on dark surfaces.
    root.style.setProperty('--ink-on-dark', isDark ? resolved.ink : '#F9F9F7');
    root.style.setProperty('--bg-secondary', surfaces.secondary);
    // Opaque sidebar floor; --sidebar-material-color is the separate translucent tint.
    root.style.setProperty('--bg-sidebar', isDark ? surfaces.surfaceUnder : surfaces.sidebarMaterial);
    root.style.setProperty('--sidebar-material-color', surfaces.sidebarMaterial);
    // In dark the card shares the sidebar floor; the palette's lighter card read too pale on it.
    // Claude Desktop's fizzy-lake dark mode elevates cards (--cds-surface-2: #1F1F1F) above #191919.
    const darkCard = resolved.presetId === 'claude' ? '#1F1F1F' : surfaces.surfaceUnder;
    root.style.setProperty('--bg-card', isDark ? darkCard : surfaces.card);

    if (isDark) root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');
    root.style.setProperty('--sidebar-material-tint', '70%');
    root.style.setProperty(
      '--sidebar-preview-shadow',
      isDark
        ? '0 0 0 1px rgba(0,0,0,0.07), 3px 0 6px -2px rgba(0,0,0,0.09), 10px 0 22px -6px rgba(0,0,0,0.11), 26px 0 54px -16px rgba(0,0,0,0.12)'
        : `0 0 0 1px rgba(${ink},0.03), 3px 0 6px -2px rgba(${ink},0.035), 10px 0 22px -6px rgba(${ink},0.04), 26px 0 54px -16px rgba(${ink},0.05)`,
    );
    root.style.setProperty('--text-primary', resolved.ink);
    root.style.setProperty('--text-secondary', textSecondary);
    root.style.setProperty('--text-tertiary', textTertiary);
    root.style.setProperty('--sidebar-text', alpha(0.85));
    root.style.setProperty('--sidebar-text-muted', textSecondary);
    // Match the reference tiers at the default contrast, without overriding Noa's palette or contrast setting.
    const sidebarContrast = contrast - CONTRAST_DEFAULTS[variant] / 100;
    const sidebarPrimaryAlpha = inkAlpha(isDark ? 0.93 : 0.9, 0.03, sidebarContrast);
    root.style.setProperty('--sidebar-primary-ink', alpha(sidebarPrimaryAlpha));
    const customInk = (isDark ? settings.appearance.darkChromeTheme : settings.appearance.lightChromeTheme)?.ink;
    const usesNeutralSidebarInk = !customInk && (resolved.presetId === 'noa' || resolved.presetId === 'claude');
    const neutralInk = isDark ? '255,255,255' : '0,0,0';
    const atDefaultContrast = raw === CONTRAST_DEFAULTS[variant];
    const hasCustomSurface = (isDark ? settings.appearance.darkChromeTheme : settings.appearance.lightChromeTheme)?.surface;
    root.style.setProperty('--coding-prose-ink', usesNeutralSidebarInk && atDefaultContrast && !hasCustomSurface
      ? (isDark ? '#FFFFFFED' : '#000000E6')
      : '');
    // Use the reference's neutral ink for the glyphs and secondary sidebar text only.
    if (usesNeutralSidebarInk) {
      // Keep Claude Code's exact alpha bytes at default contrast; custom contrast still follows the slider.
      const glyphInk = atDefaultContrast
        ? (isDark ? '#FFFFFFED' : '#000000E6')
        : `rgba(${neutralInk},${sidebarPrimaryAlpha})`;
      root.style.setProperty('--sidebar-glyph-ink', glyphInk);
    } else {
      root.style.removeProperty('--sidebar-glyph-ink');
    }
    const secondaryAlpha = inkAlpha(isDark ? 0.57 : 0.6, 0.12, sidebarContrast);
    root.style.setProperty('--sidebar-secondary-ink', usesNeutralSidebarInk
      ? atDefaultContrast ? (isDark ? '#FFFFFF91' : '#0009') : `rgba(${neutralInk},${secondaryAlpha})`
      : alpha(secondaryAlpha));
    // Thin folder outlines need more contrast than a filled section label.
    root.style.setProperty('--sidebar-folder-ink', alpha(inkAlpha(isDark ? 0.84 : 0.82, 0.06, sidebarContrast)));
    root.style.setProperty('--sidebar-row-hover', alpha(inkAlpha(isDark ? 0.075 : 0.05, 0.03, sidebarContrast)));
    root.style.setProperty('--sidebar-row-selected', alpha(inkAlpha(isDark ? 0.15 : 0.1, 0.05, sidebarContrast)));
    root.style.setProperty('--icon-ink', textSecondary);
    root.style.setProperty('--divider-subtle', border);
    root.style.setProperty('--border-default', border);
    root.style.setProperty('--border-light', divider);
    root.style.setProperty('--border-strong', borderStrong);
    root.style.setProperty('--border-primary', 'var(--border-default)');
    root.style.setProperty('--panel-divider', 'var(--divider-subtle)');
    root.style.setProperty('--control-shadow-ink', '#000000');
    root.style.setProperty('--effort-menu', isDark ? surfaces.card : `rgb(${mixRgb(surfaceRgb, '255,255,255', 0.45)})`);
    root.style.setProperty('--effort-chip', alpha(isDark ? 0.052 : 0.049));
    root.style.setProperty('--effort-track', alpha(isDark ? 0.084 : 0.078));
    root.style.setProperty('--effort-dot', alpha(isDark ? 0.71 : 0.695));
    root.style.setProperty('--effort-thumb', isDark ? resolved.ink : surfaces.card);

    root.style.setProperty('--accent-color', resolved.accent);
    const semanticColors = resolveSemanticColors(settings.appearance, isDark);
    root.style.setProperty('--diff-added', semanticColors.diffAdded);
    root.style.setProperty('--diff-removed', semanticColors.diffRemoved);
    root.style.setProperty('--skill-color', semanticColors.skill);
    const cardTheme = isDark ? settings.appearance.darkChromeTheme : settings.appearance.lightChromeTheme;
    const usesReferenceCardInk = usesNeutralSidebarInk && !cardTheme?.surface && atDefaultContrast;
    const cardInk = {
      primary: usesReferenceCardInk ? (isDark ? '#FFFFFFED' : '#000000E6') : '',
      secondary: usesReferenceCardInk ? (isDark ? '#FFFFFF91' : '#0009') : '',
      border: usesReferenceCardInk ? (isDark ? '#FFFFFF0A' : '#00000014') : '',
      hover: usesReferenceCardInk ? (isDark ? '#FFFFFF13' : '#0000000D') : '',
      added: usesReferenceCardInk && !cardTheme?.semanticColors?.diffAdded ? (isDark ? '#32D74B' : '#006C10') : '',
      removed: usesReferenceCardInk && !cardTheme?.semanticColors?.diffRemoved ? (isDark ? '#F49090' : '#A42528') : '',
    };
    for (const [role, ink] of Object.entries(cardInk)) root.style.setProperty(`--turn-card-${role}`, ink);

    const codeTheme = resolveCodeTheme(resolveCodeThemeId(settings.appearance, isDark), variant);
    root.dataset.codeTheme = codeTheme.id;
    root.style.setProperty('--hljs-keyword', codeTheme.colors.keyword);
    root.style.setProperty('--hljs-string', codeTheme.colors.string);
    root.style.setProperty('--hljs-number', codeTheme.colors.number);
    root.style.setProperty('--hljs-type', codeTheme.colors.type);
    root.style.setProperty('--hljs-title', codeTheme.colors.title);
    root.style.setProperty('--hljs-built-in', codeTheme.colors.builtIn);
    root.style.setProperty('--hljs-attr', codeTheme.colors.attr);
    root.style.setProperty('--hljs-variable', codeTheme.colors.variable);
    root.style.setProperty('--hljs-tag', codeTheme.colors.tag);
    root.style.setProperty('--hljs-meta', codeTheme.colors.meta);
    root.style.setProperty('--hljs-comment', codeTheme.colors.comment);
    root.style.setProperty('--hljs-comment-style', codeTheme.colors.commentStyle ?? 'normal');
    // Interactive fills follow the same contrast-driven control tiers as the reference palette.
    root.style.setProperty('--fill-hover', fillHover);
    root.style.setProperty('--fill-active', alpha(isDark ? 0.16 : 0.12));
    // A stored preference stays inert where the shell has no window material to show through.
    const translucent = !classic && activeTranslucency(settings.appearance.translucentSidebar, isDark) && supportsSidebarTranslucency();
    root.dataset.pointerCursors = settings.appearance.usePointerCursors ? 'enabled' : 'disabled';
    root.dataset.translucentSidebar = translucent ? 'enabled' : 'disabled';
    // 'system' leaves this false so the @media (prefers-reduced-motion) rules and JS matchMedia checks decide.
    root.dataset.reduceMotion = settings.appearance.motion === 'reduced' ? 'true' : 'false';

    // The shell owns the native material; the renderer sends only the preference plus the opaque
    // fallback colour used when translucency is off or the platform has no backdrop support.
    void window.noaDesktop?.appearance?.setSidebarTranslucency?.(translucent, surfaces.primary, settings.appearance.theme)
      ?.catch(() => { /* desktop-only; ignore if the bridge is unavailable */ });
    void window.noaDesktop?.appearance?.setSquareWindow?.(classic)
      .then((square) => { root.dataset.squareWindow = String(square); })
      .catch(() => { /* desktop-only */ });
  }, [
    isDark,
    settings.appearance.theme,
    settings.appearance.lightChromeTheme,
    settings.appearance.darkChromeTheme,
    settings.appearance.contrast,
    settings.appearance.translucentSidebar,
    settings.appearance.usePointerCursors,
    settings.appearance.motion,
  ]);

  const themeFonts = settings.appearance.fonts;
  const uiFamily = themeFonts?.ui ?? SYSTEM_DEFAULT_FONT;
  const contentChoice = themeFonts?.content ?? CONTENT_SAME_AS_UI;
  const contentFamily = contentChoice === CONTENT_SAME_AS_UI ? uiFamily : contentChoice;
  const uiFace = themeFonts?.uiFace;
  const contentFace = contentChoice === CONTENT_SAME_AS_UI ? uiFace : themeFonts?.contentFace;
  const codeFamily = themeFonts?.code ?? SYSTEM_DEFAULT_FONT;
  const codeFace = themeFonts?.codeFace;

  // A selected face is declared through local() under its own family, so the exact face renders; the
  // family stack follows as the fallback, and the platform defaults have no face at all.
  const faceRules = [...new Map(
    [uiFace, contentFace, codeFace]
      .filter((face): face is ThemeFontFace => Boolean(face))
      .map((face) => [face.postscriptName, face]),
  ).values()].map(faceFontFaceRule).join('\n      ');
  const withFace = (face: ThemeFontFace | undefined, stack: string) =>
    face ? `${quoteFamily(faceFamilyName(face))}, ${stack}` : stack;
  // A preset with its own typeface (System 7) replaces the UI font; the stored choice returns with other presets.
  const fontFamilyStyle = `var(--noa-preset-font, ${withFace(uiFace, resolveFontFamily(uiFamily))})`;
  const contentFontFamilyStyle = contentChoice === CONTENT_SAME_AS_UI
    ? fontFamilyStyle
    : withFace(contentFace, resolveFontFamily(contentFamily));
  const responseFamily = settings.appearance.responseFont ?? CONTENT_SAME_AS_UI;
  const responseFontFamilyStyle = responseFamily === CONTENT_SAME_AS_UI
    ? 'var(--font-content)'
    : resolveFontFamily(responseFamily);
  const codeFontFamilyStyle = withFace(codeFace, resolveFontFamily(codeFamily, MONO_FONT_STACK));
  const rawUiSize = Number(settings.appearance.uiFontSize);
  const uiFontSize = Number.isFinite(rawUiSize) ? Math.min(24, Math.max(10, rawUiSize)) : 14;
  const rawCodeSize = Number(settings.appearance.codeFontSize);
  const codeFontSize = Number.isFinite(rawCodeSize) ? Math.min(24, Math.max(10, rawCodeSize)) : 13;
  const textScale = uiFontSize / 14;
  const transcriptOffset = ({ small: -1, medium: 0, large: 2 } as Record<string, number>)[settings.appearance.transcriptTextSize] ?? 0;
  const transcriptTextSize = Math.min(18, Math.max(11, uiFontSize + transcriptOffset));
  const codingProseSize = 15 + transcriptOffset; // Medium matches the reference prose size; independent of UI font size.
  const userMessageLineHeight = ({ 11: 16, 12: 17, 13: 18, 14: 18, 15: 22, 16: 24, 17: 26, 18: 28 } as Record<number, number>)[transcriptTextSize] ?? 18;
  const personalBubble = findPersonalBubblePreset(settings.personal?.bubblePreset);
  const personalBubbleTail = settings.personal?.bubbleTail ?? true;

  // Second of two !important colour-remap layers (index.css holds the dark set). This sheet is later in
  // document order and wins any overlap; keep the two in sync.
  return (
    <style>{`
      ${faceRules}
      /* CSS variable-based overrides — work in both light and dark */
      .bg-\\[\\#EFEAE3\\]     { background-color: var(--bg-secondary) !important; }
      .bg-\\[\\#CC7D5E\\]     { background-color: var(--accent-color) !important; }
      .bg-\\[\\#EFEAE3\\]\\/30 { background-color: color-mix(in srgb, var(--bg-secondary) 30%, transparent) !important; }
      .bg-\\[\\#EFEAE3\\]\\/50 { background-color: color-mix(in srgb, var(--bg-secondary) 50%, transparent) !important; }
      .bg-\\[\\#CC7D5E\\]\\/10 { background-color: color-mix(in srgb, var(--accent-color) 10%, transparent) !important; }

      .text-\\[\\#CC7D5E\\]     { color: var(--accent-color) !important; }
      .hover\\:text-\\[\\#CC7D5E\\]:hover { color: var(--accent-color) !important; }
      .hover\\:text-\\[\\#2D2D2B\\]:hover { color: var(--text-primary) !important; }
      .group:hover .group-hover\\:text-\\[\\#CC7D5E\\] { color: var(--accent-color) !important; }

      .border-\\[\\#CC7D5E\\]      { border-color: var(--accent-color) !important; }
      .hover\\:border-\\[\\#CC7D5E\\]:hover  { border-color: var(--accent-color) !important; }
      .border-\\[\\#CC7D5E\\]\\/50 { border-color: color-mix(in srgb, var(--accent-color) 50%, transparent) !important; }
      .border-\\[\\#CC7D5E\\]\\/60 { border-color: color-mix(in srgb, var(--accent-color) 60%, transparent) !important; }

      .shadow-\\[4px_4px_0_0_rgba\\(45\\,45\\,43\\,1\\)\\] { box-shadow: 0 4px 12px 0 color-mix(in srgb, var(--control-shadow-ink) 28%, transparent) !important; }
      .shadow-\\[2px_2px_0_0_rgba\\(45\\,45\\,43\\,1\\)\\] { box-shadow: 0 2px 6px 0 color-mix(in srgb, var(--control-shadow-ink) 24%, transparent) !important; }
      .shadow-\\[inset_4px_0px_0px_0px_\\#CC7D5E\\]          { box-shadow: inset 4px 0px 0px 0px var(--accent-color) !important; }

      .selection\\:bg-\\[\\#CC7D5E\\] *::selection { background-color: color-mix(in srgb, var(--text-primary) 14%, transparent) !important; }
      .selection\\:bg-\\[\\#CC7D5E\\]::selection   { background-color: color-mix(in srgb, var(--text-primary) 14%, transparent) !important; }

      .prose-a\\:text-\\[\\#CC7D5E\\] a         { color: var(--accent-color) !important; }
      .prose-pre\\:text-\\[\\#2D2D2B\\] pre      { color: var(--text-primary) !important; }
      .prose-code\\:text-\\[\\#CC7D5E\\] code    { color: var(--accent-color) !important; }

      .font-ui { font-family: ${fontFamilyStyle} !important; }
      body {
        background-color: var(--bg-primary);
        color: var(--text-primary);
        font-family: ${fontFamilyStyle} !important;
        /* The selected face carries its own weight and slant; the body itself stays upright. */
        font-weight: 400;
        font-style: normal;
        /* Content bold sits a fixed step above the body so **strong** never flattens into the text around it. */
        --font-weight-content-bold: 600;
      }
      /* Code keeps its upright face; the UI font style is for prose and chrome. */
      code, pre, kbd, samp { font-style: normal; }
      /* Text tiers follow Codex Electron's 14px body / 13px small / 12px caption ramp. */
      :root {
        --font-ui-size: ${uiFontSize}px;
        --text-body: ${uiFontSize}px;
        --transcript-text-size: ${transcriptTextSize}px;
        --coding-prose-size: ${codingProseSize}px;
        --user-message-line-height: ${userMessageLineHeight}px;
        --text-chat-sm: ${Math.round(13 * textScale)}px;
        --text-caption: ${Math.round(12 * textScale)}px;
        --text-micro: ${Math.round(11 * textScale)}px;
        --text-heading: ${Math.round(16 * textScale)}px;
        --text-heading-sm: ${Math.round(18 * textScale)}px;
        --text-title: ${Math.round(26 * textScale)}px;
        --code-font-size: ${codeFontSize}px;
        --font-mono: ${codeFontFamilyStyle};
        --font-serif: ${resolveFontFamily(settings.appearance.serifFont ?? SYSTEM_DEFAULT_FONT, SERIF_FONT_STACK)};
        --font-response: ${responseFontFamilyStyle};
        /* Conversation typeface: turn items read these so the composer and chrome stay on the UI font. */
        --font-content: ${contentFontFamilyStyle};
        --content-font-weight: 400;
        --content-font-style: normal;
      }
      code, pre { font-size: var(--code-font-size); }

      :is([data-personal-chat], [data-personal-conversation]) {
        --personal-sent-fill: ${personalBubble.light.fill};
        --personal-sent-text: ${personalBubble.light.text};
      }
      [data-theme="dark"] :is([data-personal-chat], [data-personal-conversation]) {
        --personal-sent-fill: ${personalBubble.dark.fill};
        --personal-sent-text: ${personalBubble.dark.text};
      }
      ${personalBubbleTail ? '' : `
      [data-personal-chat] .noa-user-message-bubble {
        margin-right: 0;
        border-bottom-right-radius: 18px;
      }
      [data-personal-chat] .noa-user-message-bubble::after {
        display: none;
      }
      `}

      ${settings.appearance.usePointerCursors ? '' : `
      html[data-pointer-cursors="disabled"] button:not(:disabled),
      html[data-pointer-cursors="disabled"] a[href],
      html[data-pointer-cursors="disabled"] summary,
      html[data-pointer-cursors="disabled"] [role="button"],
      html[data-pointer-cursors="disabled"] [role="switch"],
      html[data-pointer-cursors="disabled"] input[type="button"]:not(:disabled),
      html[data-pointer-cursors="disabled"] input[type="submit"]:not(:disabled),
      html[data-pointer-cursors="disabled"] input[type="reset"]:not(:disabled),
      html[data-pointer-cursors="disabled"] input[type="checkbox"]:not(:disabled),
      html[data-pointer-cursors="disabled"] input[type="radio"]:not(:disabled),
      html[data-pointer-cursors="disabled"] input[type="color"]:not(:disabled),
      html[data-pointer-cursors="disabled"] .cursor-pointer:not(.cursor-default):not(.cursor-text):not(.cursor-not-allowed):not(.cursor-col-resize):not(.cursor-row-resize):not(.cursor-zoom-in):not(.cursor-zoom-out) {
        cursor: default !important;
      }
      `}
    `}</style>
  );
}

export default memo(
  ThemeInjector,
  (prev, next) =>
    prev.settings.appearance === next.settings.appearance &&
    prev.settings.personal === next.settings.personal,
);
