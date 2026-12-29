import type { ShortcutBindings } from './lib/shortcuts';
import type { PersonalBubblePresetId } from './lib/personalBubbles';
/** One selectable face of a locally installed family, as stored in the theme. */
export interface ThemeFontFace {
  family: string;
  fullName: string;
  postscriptName: string;
  /** The face's own style name ("Regular", "Thin"); absent in values saved before it was recorded. */
  style?: string;
}

/** Font choices, shared by the light and dark themes. */
export interface ThemeFonts {
  /** Family name, or SYSTEM_DEFAULT_FONT for the platform UI face. */
  ui: string;
  uiFace?: ThemeFontFace;
  /** Family name, SYSTEM_DEFAULT_FONT, or CONTENT_SAME_AS_UI to follow the UI pair. */
  content: string;
  contentFace?: ThemeFontFace;
  /** Family name, or SYSTEM_DEFAULT_FONT for the platform monospace face. */
  code: string;
  codeFace?: ThemeFontFace;
}

export interface SemanticColors {
  diffAdded?: string;
  diffRemoved?: string;
  skill?: string;
}

export interface ChromeThemeConfig {
  presetId: string;
  surface?: string;
  ink?: string;
  accent?: string;
  codeThemeId?: string;
  semanticColors?: SemanticColors;
}

export interface AppSettings {
  appearance: {
    theme: 'light' | 'dark' | 'system';
    lightChromeTheme?: ChromeThemeConfig;
    darkChromeTheme?: ChromeThemeConfig;
    fonts: ThemeFonts;
    /** 0–100 per variant: the light and dark palettes have different resting points. */
    contrast: { light: number; dark: number };
    maxWidth: number;
    usePointerCursors: boolean;
    /** Native window material behind the sidebar; per variant, like the other theme colours. */
    translucentSidebar: { light: boolean; dark: boolean };
    /** Interface motion: follow the computer's Reduce motion setting, or always reduce. */
    motion: 'system' | 'reduced';
    uiFontSize: number;
    /** Conversation text, relative to the UI font size (small -1px, large +2px). */
    transcriptTextSize: 'small' | 'medium' | 'large';
    /** Whether tool groups and reasoning stay folded (normal), reasoning expands (thinking), or everything expands inline (verbose). */
    transcriptView: 'normal' | 'focus' | 'thinking' | 'verbose';
    codeFontSize: number;
    /** Typeface for serif headings: SYSTEM_DEFAULT_FONT or an installed family. */
    serifFont: string;
    /** Typeface for assistant replies: an installed family, SYSTEM_DEFAULT_FONT, or CONTENT_SAME_AS_UI to follow the content font. */
    responseFont?: string;
  };
  composer: {
    sendShortcut: 'enter' | 'modifier-enter' | 'modifier-enter-multiline';
    /** Whether a follow-up sent during a running turn queues behind it or steers into it. */
    followUpMode: 'queue' | 'steer';
    /** Shows Bypass permissions in the composer's permission menu. On by default. */
    showFullAccess: boolean;
    showContextUsage: boolean;
    /** Native caret in the composer instead of the animated one. Off by default. */
    systemCaret: boolean;
    /** Synthesized notes while a reply streams in. Off by default. */
    streamSound: { enabled: boolean; preset: 'classic' | 'ethereal'; volume: number };
    /** Mascot perched above the new-task composer before a session starts. */
    mascot: 'clawd' | 'clippy' | 'rocky' | 'none';
  };
  terminal: {
    /** Where the terminal shortcut opens a terminal: the bottom panel or a right-panel tab. */
    defaultLocation: 'bottom' | 'right';
    /** An installed font for terminals (e.g. a Nerd Font for prompt icons); empty uses the code font. */
    fontFamily: string;
  };
  /** Bindings for the customizable global shortcuts; an empty binding disables one. */
  shortcuts: ShortcutBindings;
  agent: {
    // 'inherit' starts sessions in the mode from Noa's settings.json instead of overriding it.
    permissionDefault: 'inherit' | 'default' | 'acceptEdits' | 'plan' | 'auto';
    /** Output style for new chats: 'inherit' keeps the CLI's own outputStyle setting. */
    outputStyle: string;
    /** Effort level new side chats start at: 'inherit' takes the main session's. */
    sideChatEffort: 'inherit' | 'low' | 'medium' | 'high';
  };
  notifications: {
    /** Finished turns: never, only while the window is not focused, or always. */
    turnMode: 'off' | 'unfocused' | 'always';
    /** macOS system sound name, 'default', 'classic' (plays the default), or 'none' (silent). */
    sound: string;
    permissions: boolean;
    /** Covers both questions Noa asks and input an MCP server requests. */
    questions: boolean;
    /** Badge on the Dock icon while a notification is waiting and the window is not focused. */
    dot: boolean;
    /** Bounce the Dock icon when a permission request or question arrives in the background. */
    bounce: boolean;
  };
  personal: {
    /** Sent-message bubble color preset in Personal Agent chat. */
    bubblePreset: PersonalBubblePresetId;
    /** Subtle bottom-right corner tail on sent messages in Personal Agent chat. */
    bubbleTail: boolean;
  };
}

export interface DesktopPrefs {
  keepInTray: boolean;
  keepAwakeWhileWorking: boolean;
  keepAwakeOnBattery: boolean;
}

export interface DesktopAppInfo {
  version: string;
  platform: string;
  updatesEnabled: boolean;
  traySupported: boolean;
}

// The desktop update lifecycle the sidebar button reflects; see electron/main.cjs.
export type AppUpdateState =
  | { status: "idle" }
  | { status: "downloading"; version: string; percent: number }
  | { status: "ready" | "installing"; version: string }

// A website sign-in kept in the desktop app's secure store; the password never leaves the main process.
export interface SavedLogin { id: string; origin: string; username: string; mode: "auto" | "ask" }
export interface ChromeScan { found: { origin: string; username: string }[]; cookies: boolean }
export type LoginRequest =
  | { action: "list" | "chrome-scan" }
  | { action: "add"; origin: string; username: string; password: string; mode: SavedLogin["mode"] }
  | { action: "remove"; id: string }
  | { action: "set-mode"; id: string; mode: SavedLogin["mode"] }
  | { action: "chrome-import"; origins: string[]; cookies: boolean; cwd: string }
  | { action: "clear-cookies"; cwd: string }

declare global {
  interface Window {
    noaDesktop?: {
      selectProjectDirectories?: () => Promise<string[]>;
      selectProjectDirectory?: () => Promise<string | undefined>;
      getPathForFile?: (file: File) => string;
      fileInfo?: (path: string) => Promise<{ directory: boolean; thumbnail?: string } | undefined>;
      openPath?: (path: string) => Promise<{ ok?: boolean; error?: string } | undefined>;
      logins?: (request: LoginRequest) => Promise<{ logins?: SavedLogin[]; imported?: { logins: number; cookies: number } } & Partial<ChromeScan>>;
      prefs?: {
        get: () => Promise<DesktopPrefs | undefined>;
        set: (patch: Partial<DesktopPrefs>) => Promise<DesktopPrefs | undefined>;
        subscribe: (listener: (prefs: DesktopPrefs) => void) => () => void;
      };
      updates?: {
        getState: () => Promise<AppUpdateState | undefined>;
        checkNow?: () => Promise<{ enabled: boolean } | undefined>;
        install: () => Promise<void>;
        confirmLaunch?: () => void;
        subscribe: (listener: (state: AppUpdateState) => void) => () => void;
      };
      preview?: {
        command: (message: { action: string; id: string; cwd?: string; url?: string; rect?: { x: number; y: number; width: number; height: number } | null; viewport?: number[] }) => Promise<{ error?: string } | undefined>;
        subscribe: (listener: (state: { id: string; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean; error?: string }) => void) => () => void;
        onAgentOpen?: (listener: (payload: { id: string; cwd: string; url: string }) => void) => () => void;
      };
      app?: {
        getInfo?: () => Promise<DesktopAppInfo | undefined>;
        onNewPersonalChat?: (listener: () => void) => () => void;
        onOpenBriefings?: (listener: () => void) => () => void;
      };
      appearance?: {
        supportsSidebarTranslucency?: boolean;
        zoom?: {
          getState: () => Promise<{ percent: number; presets: readonly number[] }>;
          set: (percent: number) => Promise<number>;
          subscribe: (listener: (percent: number) => void) => () => void;
        };
        setSidebarTranslucency?: (enabled: boolean, surfaceColor: string, theme: string) => Promise<void>;
        /** Resolves to whether this window has square corners; asking for the other shape replaces the window. */
        setSquareWindow?: (square: boolean) => Promise<boolean>;
        windowControl?: (action: 'close' | 'zoom') => Promise<void>;
      };
      notifications?: {
        configure: (settings: AppSettings['notifications']) => Promise<void>;
        previewSound?: (sound: string) => Promise<void>;
      };
    };
  }
}
