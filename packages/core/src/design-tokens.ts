/**
 * FILE: packages/core/src/design-tokens.ts
 * PURPOSE: The single cross-platform source of truth for Mushi widget design.
 *
 * Every platform SDK (web Shadow-DOM CSS, React Native components, Capacitor
 * native sheet) reads its colours, spacing, radii, typography, z-index scale,
 * motion, launcher geometry, and default copy from this module so the widget
 * renders coherently everywhere. `@mushi-mushi/core` is already a dependency
 * of every platform package, which is why the tokens live here rather than in
 * a separate published package — one import path, no extra build wiring.
 *
 * Colour values mirror the historical washi/vermillion palette previously
 * inlined in `@mushi-mushi/web`'s styles.ts so the visual identity is
 * unchanged; `@mushi-mushi/web` imports mushiPalette() + MUSHI_* here
 * instead of duplicating hex literals.
 */

export type MushiThemeMode = 'light' | 'dark';

export interface MushiColorPalette {
  /** washi cream / dark wash — primary surface */
  paper: string;
  /** elevated surface (panels, sheets) */
  paperRaised: string;
  /** sumi black / cream type — primary text */
  ink: string;
  /** captions, descriptions */
  inkMuted: string;
  /** disabled, separators */
  inkFaint: string;
  /** dim text */
  inkDim: string;
  /** hairline rules */
  rule: string;
  /** stronger rules / borders */
  ruleStrong: string;
  /** 朱 hanko red — signature accent */
  accent: string;
  /** ~8–12% accent wash */
  accentWash: string;
  /** accessible text on the accent wash */
  accentInk: string;
  /** success */
  ok: string;
  /** danger / destructive */
  danger: string;
}

/**
 * Light-mode palette. `ok` is aligned with brand.tokens.json `jade` (was Tailwind green-600 — drifted);
 * `danger` with brand.tokens.json `viz-danger` (was Tailwind red-600 — drifted). Notes stay up here, not beside the keys: a comment inside an object ships in the unminified bundle.
 */
export const MUSHI_COLORS_LIGHT: MushiColorPalette = {
  paper: '#F8F4ED',
  paperRaised: '#FFFFFF',
  ink: '#0E0D0B',
  inkMuted: '#5C5852',
  inkFaint: '#9A9489',
  inkDim: '#6E6760',
  rule: 'rgba(14,13,11,0.10)',
  ruleStrong: 'rgba(14,13,11,0.16)',
  accent: '#E03C2C',
  accentWash: 'rgba(224,60,44,0.08)',
  accentInk: '#7A1F15',
  ok: '#2D7A55',
  danger: '#B83232',
};

/** Dark-mode palette. `ok` is aligned with brand.tokens.json `dark-jade`; `danger` with `dark-viz-danger`. */
export const MUSHI_COLORS_DARK: MushiColorPalette = {
  paper: '#0F0E0C',
  paperRaised: '#1A1815',
  ink: '#F2EBDD',
  inkMuted: '#928B7E',
  inkFaint: '#5A5650',
  inkDim: '#7A7268',
  rule: 'rgba(242,235,221,0.10)',
  ruleStrong: 'rgba(242,235,221,0.18)',
  accent: '#FF5A47',
  accentWash: 'rgba(255,90,71,0.12)',
  accentInk: '#FFE5E0',
  ok: '#3A9E6E',
  danger: '#E05555',
};

/** Reward tier accent colours — editorial palette, not Tailwind defaults. */
export const MUSHI_TIER_COLORS = {
  free: MUSHI_COLORS_LIGHT.inkMuted,
  explorer: '#2563EB',
  contributor: '#7C3AED',
  champion: '#D97706',
  default: MUSHI_COLORS_LIGHT.accent,
} as const;

/** Neon beta banner — web `.mushi-banner.neon` + RN sheet header parity. */
export const MUSHI_BANNER_NEON = {
  bg: '#0FFF50',
  fg: '#0a1a0a',
  border: '#00C43A',
} as const;

/** On-accent button text (hanko stamp, submit CTA). */
export const MUSHI_ON_ACCENT = '#FAF7F0';

/** Pure white for assistant bubbles on accent backgrounds. */
export const MUSHI_INVERSE = '#ffffff';

/** Disabled control fill (inactive category chips, muted buttons). */
export const MUSHI_CONTROL_DISABLED = {
  light: '#d1d1d6',
  dark: '#3a3a3c',
} as const;

/** Drop-shadow ink for RN shadowColor (sumi black). */
export const MUSHI_SHADOW_INK = '#000000';

/** Submit-button depth shadow (accent ink, mode-specific). */
export const MUSHI_ACCENT_SHADOW = {
  light: '#9A2A1E',
  dark: '#7A1F15',
} as const;

/** Brand banner border under vermillion strip. */
export const MUSHI_BANNER_BRAND_BORDER = {
  light: '#B52F1F',
  dark: '#C4321E',
} as const;

/** Reporter inbox status chip colours (fg / bg / border). */
export interface MushiReporterStatusTone {
  fg: string;
  bg: string;
  border: string;
}

export const MUSHI_REPORTER_STATUS: Record<
  MushiThemeMode,
  Record<'sent' | 'review' | 'fixing' | 'fixed', MushiReporterStatusTone>
> = {
  light: {
    sent: { fg: '#1E4A8C', bg: 'rgba(30,74,140,0.08)', border: 'rgba(30,74,140,0.16)' },
    review: { fg: '#8A5A00', bg: 'rgba(180,120,0,0.10)', border: 'rgba(180,120,0,0.18)' },
    fixing: { fg: '#9A3D12', bg: 'rgba(224,60,44,0.10)', border: 'rgba(224,60,44,0.18)' },
    fixed: { fg: '#1F6B3A', bg: 'rgba(31,107,58,0.10)', border: 'rgba(31,107,58,0.18)' },
  },
  dark: {
    sent: { fg: '#A8C4FF', bg: 'rgba(120,160,255,0.12)', border: 'rgba(120,160,255,0.22)' },
    review: { fg: '#FFD27A', bg: 'rgba(255,190,90,0.12)', border: 'rgba(255,190,90,0.22)' },
    fixing: { fg: '#FFB899', bg: 'rgba(255,120,60,0.12)', border: 'rgba(255,120,60,0.24)' },
    fixed: { fg: '#8FE3B0', bg: 'rgba(80,200,130,0.12)', border: 'rgba(80,200,130,0.22)' },
  },
};

/**
 * Report-type tile colours (web widget report screen, ADR 0070). One hue per
 * type, so a reporter recognises the type by colour and icon before reading:
 * bug red, slow amber, looks-wrong violet, confusing blue, idea green, other grey.
 *
 * - `solid`: tile border and the panel header stripe; ≥ 3:1 on the panel.
 * - `ink`: the tile icon and tinted text; ≥ 4.5:1 on both washes.
 * - The tile fill is `solid` at MUSHI_REPORT_TYPE_WASH (unpicked / picked).
 *
 * Measured on `#FFFFFF` (light) and `#121212` (dark), the system Canvas the
 * panel defaults to; `design-tokens.test.ts` asserts every ratio.
 */
export type MushiReportTypeId = 'bug' | 'slow' | 'visual' | 'confusing' | 'idea' | 'other';

export interface MushiReportTypeTone {
  solid: string;
  ink: string;
}

export const MUSHI_REPORT_TYPE_COLORS: Record<MushiThemeMode, Record<MushiReportTypeId, MushiReportTypeTone>> = {
  light: {
    bug: { solid: '#D92D20', ink: '#B42318' },
    slow: { solid: '#B54708', ink: '#93370D' },
    visual: { solid: '#7A3FE4', ink: '#6427C9' },
    confusing: { solid: '#2160E0', ink: '#1849A9' },
    idea: { solid: '#14803C', ink: '#0E6630' },
    other: { solid: '#667085', ink: '#475467' },
  },
  dark: {
    bug: { solid: '#F97066', ink: '#FDA29B' },
    slow: { solid: '#F79009', ink: '#FEC84B' },
    visual: { solid: '#A48AFB', ink: '#C9B8FD' },
    confusing: { solid: '#5B9BF8', ink: '#9EC5FC' },
    idea: { solid: '#3CCB7F', ink: '#8DE8B4' },
    other: { solid: '#98A2B3', ink: '#D0D5DD' },
  },
};

/** Tile fill opacity of `solid`: unpicked (`wash`) and picked (`strong`). */
export const MUSHI_REPORT_TYPE_WASH: Record<MushiThemeMode, { wash: number; strong: number }> = {
  light: { wash: 0.08, strong: 0.14 },
  dark: { wash: 0.14, strong: 0.24 },
};

/** Resolve the palette for a theme mode. */
export function mushiPalette(mode: MushiThemeMode): MushiColorPalette {
  return mode === 'dark' ? MUSHI_COLORS_DARK : MUSHI_COLORS_LIGHT;
}

/**
 * Spacing scale (px). Named by feel, matching the editorial design system so
 * the same rhythm reads across web and native.
 */
export const MUSHI_SPACING = {
  hairline: 2,
  tight: 4,
  snug: 8,
  comfy: 12,
  roomy: 16,
  lounge: 20,
  open: 24,
  wide: 32,
} as const;

/** Corner radii (px). Tables/strips stay sharp; controls get soft corners. */
export const MUSHI_RADIUS = {
  none: 0,
  control: 4,
  card: 10,
  sheet: 16,
  pill: 999,
} as const;

/** Typography stacks shared by every platform (system-first, no web-font fetch). */
export const MUSHI_TYPE = {
  fontDisplay: `'Iowan Old Style', 'Palatino Linotype', 'Palatino', 'Book Antiqua', 'Cambria', Georgia, 'Times New Roman', serif`,
  fontBody: `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI Variable Display', 'Segoe UI', sans-serif`,
  fontMono: `ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, 'Liberation Mono', monospace`,
  sizeBody: 14,
  sizeLabel: 12,
  sizeTitle: 16,
  lineBody: 1.55,
} as const;

/**
 * z-index scale. The host element is pass-through; only interactive surfaces
 * opt back into pointer events. Banner sits just under the FAB; panel above.
 *   - banner sits one below the trigger so an open FAB overlaps it;
 *   - the report/assistant panel sits one above the trigger;
 *   - overlay: the element-selector overlay, always on top.
 */
export const MUSHI_Z = {
  base: 99999,
  banner: 99998,
  panel: 100000,
  overlay: 2147483647,
} as const;

/** Motion signature — a soft back-out "stamp press". */
export const MUSHI_MOTION = {
  easeStamp: 'cubic-bezier(0.22, 1, 0.36, 1)',
  durationFast: 200,
  durationPanel: 300,
} as const;

/**
 * Full duration vocabulary (ms). MUSHI_MOTION retains its two values for
 * back-compat; this set adds the missing steps for micro-interactions and
 * expressive animations without changing the RN / Capacitor snapshot.
 *   - instant: fastest — tooltip show, chip hover tint;
 *   - fast: default micro-interaction — most hover / focus transitions;
 *   - base: button bloom, option-row wipe;
 *   - panel: panel enter / exit;
 *   - slow: deliberate — success stamp press, page-level transitions;
 *   - ring: stamp ring draw, long ambient animations.
 */
export const MUSHI_DURATION = {
  instant: 120,
  fast: 200,
  base: 220,
  panel: 300,
  slow: 420,
  ring: 700,
} as const;

/** Border widths (px) — editorial weight scale. `stamp`: the hanko stamp border (FAB inset accent stripe, stamp ring). */
export const MUSHI_BORDER = {
  hairline: 1,
  regular: 1.5,
  strong: 2,
  stamp: 3,
} as const;

/** Opacity scale — disabled, muted, scrim, overlay states. */
export const MUSHI_OPACITY = {
  disabled: 0.4,
  muted: 0.6,
  scrim: 0.72,
  overlay: 0.88,
} as const;

/** Letter-spacing scale — mono captions to wide stamp labels. */
export const MUSHI_LETTER_SPACING = {
  tight: '-0.01em',
  normal: '0',
  label: '0.02em',
  stamp: '0.08em',
  wide: '0.16em',
} as const;

/**
 * Launcher geometry — the numbers that previously diverged between platforms
 * (banner height, FAB size, default gutter, panel width). Centralising them
 * is what fixes the "different on every app" + safe-area bleed problems.
 *   - edgeTabWidth: the edge-tab launcher's drawn width (px);
 *   - gutter: the default gutter from the screen edge, added on top of safe-area insets;
 *   - panelWidth: the web panel width (px), matching the shipped Shadow DOM widget;
 *   - panelMaxHeight: the max panel height before the keyboard inset (px);
 *   - panelSheetBreakpoint: below this viewport width the panel becomes a full-width bottom sheet.
 */
export const MUSHI_GEOMETRY = {
  bannerHeight: 36,
  fabSize: 52,
  edgeTabWidth: 22,
  gutter: 24,
  panelWidth: 360,
  panelMaxHeight: 480,
  panelSheetBreakpoint: 480,
} as const;

/** Safe hex validator for user-supplied accent overrides (Shadow DOM CSS injection guard). */
export function safeWidgetHex(v: string): string {
  return /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : '';
}

/**
 * Resolve widget accent colours, honouring optional host overrides while
 * falling back to the canonical palette from mushiPalette().
 */
export function resolveWidgetAccent(
  mode: MushiThemeMode,
  accent = '',
  accentText = '',
): { accent: string; accentWash: string; accentInk: string } {
  const pal = mushiPalette(mode);
  const safeAccent = safeWidgetHex(accent);
  const safeAccentText = safeWidgetHex(accentText);
  const resolvedAccent = safeAccent || pal.accent;
  const accentWash = safeAccent
    ? (mode === 'dark' ? `${resolvedAccent}1F` : `${resolvedAccent}14`)
    : pal.accentWash;
  const accentInk = safeAccentText || pal.accentInk;
  return { accent: resolvedAccent, accentWash, accentInk };
}

/**
 * Default user-facing copy. Centralised so apps stop drifting on the banner
 * label / CTA wording (seen as inconsistent across the four host apps).
 */
export const MUSHI_COPY = {
  bannerLabel: 'Feedback',
  bannerMessage: 'Found a bug? Tap to report it.',
  bugCta: 'Report a bug',
  featureCta: 'Feature request',
  triggerText: '🐛',
  panelTitle: 'Send feedback',
  myReportsTab: 'My reports',
  assistantTab: 'Ask',
} as const;

/** A flat, serialisable snapshot of every token for a given theme mode. */
export interface MushiTokenSnapshot {
  mode: MushiThemeMode;
  colors: MushiColorPalette;
  spacing: typeof MUSHI_SPACING;
  radius: typeof MUSHI_RADIUS;
  type: typeof MUSHI_TYPE;
  z: typeof MUSHI_Z;
  motion: typeof MUSHI_MOTION;
  /** Full duration vocabulary — complements `motion` for micro / stamp steps. */
  duration: typeof MUSHI_DURATION;
  geometry: typeof MUSHI_GEOMETRY;
  copy: typeof MUSHI_COPY;
}

/** Build a full token snapshot for a theme mode (used by RN/Capacitor). */
export function mushiTokens(mode: MushiThemeMode): MushiTokenSnapshot {
  return {
    mode,
    colors: mushiPalette(mode),
    spacing: MUSHI_SPACING,
    radius: MUSHI_RADIUS,
    type: MUSHI_TYPE,
    z: MUSHI_Z,
    motion: MUSHI_MOTION,
    duration: MUSHI_DURATION,
    geometry: MUSHI_GEOMETRY,
    copy: MUSHI_COPY,
  };
}
