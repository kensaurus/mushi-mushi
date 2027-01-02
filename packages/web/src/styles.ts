/**
 * FILE: packages/web/src/styles.ts
 * PURPOSE: The widget's stylesheet, scoped to its shadow root.
 *
 * DESIGN (Plan 018 §1.4 — "looks like part of the host app"):
 * - Neutral by default: the host page's font, system Canvas / CanvasText for
 *   paper and ink, hairline borders mixed from the ink, and an accent that
 *   falls back to the ink. Light and dark follow `color-scheme`.
 * - Theming contract: every colour reads a public `--mushi-*` token
 *   (`--mushi-font`, `--mushi-bg`, `--mushi-fg`, `--mushi-muted`,
 *   `--mushi-surface`, `--mushi-border`, `--mushi-accent`, `--mushi-accent-fg`,
 *   `--mushi-success`, `--mushi-error`, `--mushi-radius`, `--mushi-shadow`).
 *   A host sets them on `:root` or on `#mushi-mushi-widget`; they are only
 *   READ here (into private `--_*` names), so CSS always beats JS config.
 * - One accent-filled action per view (Send, Done). Chips and badges use ink.
 * - 44px targets for primary controls, focus-visible everywhere, and every
 *   animation collapses under prefers-reduced-motion.
 * - The banner keeps its three variants (`subtle` default, `brand`, `neon`);
 *   the panel never takes the banner's colour.
 */

import { getWidgetThemeVars, safeCssColor } from './build-widget-theme';
import {
  MUSHI_DURATION,
  MUSHI_GEOMETRY,
  MUSHI_MOTION,
  MUSHI_RADIUS,
  MUSHI_SPACING,
  MUSHI_Z,
  type MushiThemeMode,
} from '@mushi-mushi/core';

/**
 * @param accent    Resolved panel accent (any CSS colour; unsafe values are dropped). '' = the ink.
 * @param accentText Text colour on the accent; '' = auto (white on a custom accent, paper on ink).
 * @param lockFg    Use `accentText` even over a host `--mushi-accent-fg` (set when that one is unreadable).
 */
export function getWidgetStyles(theme: MushiThemeMode, accent = '', accentText = '', lockFg = false): string {
  // The brand palette still colours the `brand` / `neon` banner variants.
  const v = getWidgetThemeVars(theme);
  const panelAccent = safeCssColor(accent);
  const panelAccentFg = safeCssColor(accentText);
  const {
    isDark,
    ink,
    ruleStrong,
    widgetAccent,
    shadowInk,
    ok,
    danger,
    neonBannerBg,
    neonBannerFg,
    neonBannerBorder,
    brandBannerBorder,
    brandBannerFg,
    brandBannerBtnFg,
    statusSent,
    statusReview,
    statusFixing,
    statusFixed,
    fontMono,
    easeStamp,
    zBanner,
    fabSize,
    reportTypes,
    reportTypeWash,
  } = v;
  // Report-type colours (ADR 0070): a tile carries its own; the panel carries
  // the picked one for the header stripe and the intent chips.
  const typeVars = Object.entries(reportTypes)
    .map(([id, t]) => `.mushi-tile[data-category="${id}"], .mushi-panel[data-cat="${id}"] { --_cat: ${t.solid}; --_cat-ink: ${t.ink}; }`)
    .join('\n    ');
  const neutral = reportTypes.other;
  const washPct = Math.round(reportTypeWash.wash * 100);
  const strongPct = Math.round(reportTypeWash.strong * 100);

  const { durationFast } = MUSHI_MOTION;
  const { instant: durInstant, panel: durPanel } = MUSHI_DURATION;
  const { bannerHeight, gutter, panelWidth, panelMaxHeight, panelSheetBreakpoint, edgeTabWidth } = MUSHI_GEOMETRY;
  // The launcher's attention dot: `::after` is the dot, `::before` its pulse
  // ring (6px scaled to 22px, the reach of the old 8px shadow ring). Both
  // animate only transform and opacity, so the pulse runs on the compositor;
  // the box-shadow keyframe it replaces restyled and repainted the host page on
  // every frame. It beats this many times after the launcher mounts, then
  // rests: an endless animation keeps every host page producing frames, even a
  // composited one. `pulseTrigger()` is the way to call attention again.
  // (Explained here, not in the CSS, because the stylesheet ships in the bundle.)
  const pulseBeats = 5;
  // Local, not core tokens: core's dist ships unminified under a tight budget.
  const edgeTabHeight = 48;
  const touchTarget = 44;
  const panelLauncherGap = fabSize + MUSHI_SPACING.comfy;
  const controlRadius = MUSHI_RADIUS.control;

  return `
    :host {
      all: initial;
      color-scheme: ${isDark ? 'dark' : 'light'};
      font-family: var(--mushi-font, inherit);
      font-size: var(--mushi-font-size, 14px);
      line-height: 1.45;
      --_bg: var(--mushi-bg, Canvas);
      --_fg: var(--mushi-fg, CanvasText);
      --_muted: var(--mushi-muted, color-mix(in oklab, var(--_fg) 64%, transparent));
      --_surface: var(--mushi-surface, color-mix(in oklab, var(--_bg) 94%, var(--_fg)));
      --_border: var(--mushi-border, color-mix(in oklab, var(--_fg) 16%, transparent));
      --_accent: var(--mushi-accent, ${panelAccent || 'var(--_fg)'});
      --_accent-fg: ${lockFg && panelAccentFg ? panelAccentFg : `var(--mushi-accent-fg, ${panelAccent ? panelAccentFg || 'white' : 'var(--_bg)'})`};
      --_ok: var(--mushi-success, ${ok});
      --_err: var(--mushi-error, ${danger});
      --_radius: var(--mushi-radius, 12px);
      --_shadow: var(--mushi-shadow, 0 12px 40px rgb(0 0 0 / .18));
      color: var(--_fg);
      -webkit-font-smoothing: antialiased;
      /* SDK contract: the host element is always pass-through. Only the
         interactive surfaces opt back into pointer events so the widget never
         creates an invisible touch blocker over host-app UI. */
      pointer-events: none;
    }
    /* Only actual widget controls receive touch/mouse events. */
    .mushi-trigger,
    .mushi-banner,
    .mushi-panel,
    .mushi-toast {
      pointer-events: auto;
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    button { font-family: inherit; cursor: pointer; }
    /* A finger held on a button must not select its words. A report's title and its number stay selectable. */
    button:not(.mushi-report-row, .mushi-success-receipt-id) { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }

    .mushi-trigger {
      position: fixed;
      width: ${fabSize}px;
      height: ${fabSize}px;
      min-width: 44px;
      min-height: 44px;
      border: 1px solid var(--_border);
      border-radius: ${controlRadius}px;
      background: var(--_bg);
      color: var(--_fg);
      display: flex;
      align-items: center;
      justify-content: center;
      
      font-size: 22px;
      line-height: 1;
      box-shadow:
        0 1px 0 var(--_border),
        0 6px 14px -8px rgba(${shadowInk},0.35),
        inset 0 -3px 0 var(--_accent);
      transition: transform ${durationFast}ms ${easeStamp}, opacity ${durationFast}ms ${easeStamp};
      overflow: visible;
      isolation: isolate;
    }
    .mushi-trigger::before,
    .mushi-trigger::after {
      content: '';
      position: absolute;
      top: 6px;
      right: 6px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--_accent);
      pointer-events: none;
    }
    .mushi-trigger::before {
      opacity: 0;
      animation: mushi-pulse-ring 2.4s ${easeStamp} ${pulseBeats};
    }
    .mushi-trigger::after {
      animation: mushi-pulse 2.4s ${easeStamp} ${pulseBeats};
    }
    .mushi-trigger:hover {
      transform: translateY(-2px) rotate(-1.5deg);
      box-shadow:
        0 1px 0 var(--_border),
        0 14px 24px -10px rgba(${shadowInk},0.45),
        0 0 20px -6px color-mix(in oklab, var(--_accent) 22%, transparent),
        inset 0 -3px 0 var(--_accent);
    }
    .mushi-trigger:active {
      transform: translateY(0) rotate(0);
      box-shadow:
        0 1px 0 var(--_border),
        0 2px 4px -2px rgba(${shadowInk},0.35),
        inset 0 -2px 0 var(--_accent);
    }
    .mushi-trigger:focus-visible {
      outline: 2px solid var(--_accent);
      outline-offset: 3px;
    }
    /* First-session welcome pulse. Three soft halos at 800ms each, then
       auto-clear. Uses a box-shadow ring rather than transform/scale so it
       can compose with the hover transform without fighting it. Respects
       prefers-reduced-motion. */
    @keyframes mushi-trigger-pulse {
      0%   { box-shadow: 0 0 0 0 color-mix(in oklab, var(--_accent) 55%, transparent), 0 1px 0 var(--_border), 0 10px 24px -14px rgba(${shadowInk},0.45); }
      70%  { box-shadow: 0 0 0 16px color-mix(in oklab, var(--_accent) 0%, transparent), 0 1px 0 var(--_border), 0 10px 24px -14px rgba(${shadowInk},0.45); }
      100% { box-shadow: 0 0 0 0 color-mix(in oklab, var(--_accent) 0%, transparent), 0 1px 0 var(--_border), 0 10px 24px -14px rgba(${shadowInk},0.45); }
    }
    .mushi-trigger-pulse {
      animation: mushi-trigger-pulse 800ms ${easeStamp} 3;
    }
    @media (prefers-reduced-motion: reduce) {
      .mushi-trigger-pulse { animation: none; }
    }
    .mushi-trigger.bottom-right {
      bottom: var(--mushi-bottom, calc(${gutter}px + env(safe-area-inset-bottom, 0px)));
      right: var(--mushi-right, calc(${gutter}px + env(safe-area-inset-right, 0px)));
    }
    .mushi-trigger.bottom-left  {
      bottom: var(--mushi-bottom, calc(${gutter}px + env(safe-area-inset-bottom, 0px)));
      left: var(--mushi-left, calc(${gutter}px + env(safe-area-inset-left, 0px)));
    }
    .mushi-trigger.top-right    {
      top: var(--mushi-top, calc(${gutter}px + env(safe-area-inset-top, 0px)));
      right: var(--mushi-right, calc(${gutter}px + env(safe-area-inset-right, 0px)));
    }
    .mushi-trigger.top-left     {
      top: var(--mushi-top, calc(${gutter}px + env(safe-area-inset-top, 0px)));
      left: var(--mushi-left, calc(${gutter}px + env(safe-area-inset-left, 0px)));
    }
    /* Words on the button: it grows around them, and wraps before it is wider
       than the screen. The right side keeps room for the dot. */
    .mushi-trigger.text:not(.edge-tab) {
      width: max-content;
      height: auto;
      max-width: calc(100vw - ${gutter * 2}px);
      padding: 12px 20px 14px 14px;
      font-size: 15px;
      font-weight: 600;
      line-height: 1.25;
    }
    /* ── Edge tab ───────────────────────────────────────────────────────
       The button is only the tap area (${touchTarget}px wide, transparent);
       the face drawn inside it is ${edgeTabWidth}×${edgeTabHeight}px, flush with
       the screen edge (inside the safe area). A horizontal inset/anchor is
       ignored on purpose: a tab floating off the edge reads as a card on top
       of the page. The vertical anchor still applies. */
    .mushi-trigger.edge-tab {
      width: ${touchTarget}px;
      height: ${edgeTabHeight}px;
      background: transparent;
      border: 0;
      border-radius: 0;
      box-shadow: none;
      font-size: 14px;
      justify-content: flex-end;
    }
    .mushi-trigger.edge-tab::before,
    .mushi-trigger.edge-tab::after { display: none; }
    .mushi-trigger.edge-tab:hover,
    .mushi-trigger.edge-tab:active,
    .mushi-trigger.edge-tab.dragging { transform: none; box-shadow: none; }
    .mushi-trigger-face {
      display: flex;
      align-items: center;
      justify-content: center;
      width: ${edgeTabWidth}px;
      height: 100%;
      background: var(--_bg);
      border: 1px solid var(--_border);
      border-right: 0;
      border-radius: ${controlRadius}px 0 0 ${controlRadius}px;
      box-shadow: 0 4px 12px -6px rgba(${shadowInk},0.4), inset -2px 0 0 var(--_accent);
      transition: width ${durationFast}ms ${easeStamp}, transform ${durationFast}ms ${easeStamp}, opacity ${durationFast}ms ${easeStamp};
    }
    /* A text label reads down the tab; the tab grows to fit it. */
    .mushi-trigger.edge-tab.text { height: auto; min-height: ${edgeTabHeight}px; }
    .mushi-trigger.edge-tab.text .mushi-trigger-face { height: auto; min-height: ${edgeTabHeight}px; padding: 10px 0; writing-mode: vertical-rl; font-size: 12px; white-space: nowrap; }
    .mushi-trigger.edge-tab:hover .mushi-trigger-face,
    .mushi-trigger.edge-tab:focus-visible .mushi-trigger-face { width: ${edgeTabWidth + 6}px; }
    .mushi-trigger.edge-tab:focus-visible { outline: none; }
    .mushi-trigger.edge-tab:focus-visible .mushi-trigger-face { outline: 2px solid var(--_accent); outline-offset: 2px; }
    .mushi-trigger.edge-tab.bottom-right,
    .mushi-trigger.edge-tab.top-right {
      right: calc(var(--mushi-safe-area, 1) * env(safe-area-inset-right, 0px));
    }
    .mushi-trigger.edge-tab.bottom-left,
    .mushi-trigger.edge-tab.top-left {
      left: calc(var(--mushi-safe-area, 1) * env(safe-area-inset-left, 0px));
      justify-content: flex-start;
    }
    .mushi-trigger.edge-tab.bottom-left .mushi-trigger-face,
    .mushi-trigger.edge-tab.top-left .mushi-trigger-face {
      border-right: 1px solid var(--_border);
      border-left: 0;
      border-radius: 0 ${controlRadius}px ${controlRadius}px 0;
      box-shadow: 0 4px 12px -6px rgba(${shadowInk},0.4), inset 2px 0 0 var(--_accent);
    }
    /* Scroll tuck: fade while the page moves; the tab also slides mostly
       off its edge. Focus always brings it back. */
    .mushi-trigger.tucked { opacity: 0.3; }
    .mushi-trigger.edge-tab.tucked { opacity: 1; }
    .mushi-trigger.edge-tab.tucked .mushi-trigger-face { opacity: 0.55; transform: translateX(${edgeTabWidth - 6}px); }
    .mushi-trigger.edge-tab.bottom-left.tucked .mushi-trigger-face,
    .mushi-trigger.edge-tab.top-left.tucked .mushi-trigger-face { transform: translateX(-${edgeTabWidth - 6}px); }
    .mushi-trigger.tucked:focus-visible,
    .mushi-trigger.tucked:focus-visible .mushi-trigger-face { opacity: 1; transform: none; }
    .mushi-trigger.shrunk {
      width: ${bannerHeight}px;
      height: ${bannerHeight}px;
      opacity: 0.82;
      transform: scale(0.92);
    }

    /* ── Draggable FAB ──────────────────────────────────────────────────────
       When draggable is enabled the trigger uses CSS translate to apply the
       drag offset ON TOP of the existing inset positioning, so snapping and
       safe-area clamp still work correctly via the inset vars.
       --mushi-drag-active 0|1 gates the transform so non-draggable FABs are
       completely unaffected. touch-action: none prevents browser pan/scroll
       from racing the pointer capture. */
    .mushi-trigger {
      touch-action: none;
      translate:
        calc(var(--mushi-drag-active, 0) * var(--mushi-drag-x, 0px))
        calc(var(--mushi-drag-active, 0) * var(--mushi-drag-y, 0px));
    }
    .mushi-trigger.dragging {
      cursor: grabbing !important;
      z-index: calc(var(--z, ${MUSHI_Z.base}) + 2);
      transition: none !important;
      box-shadow:
        0 1px 0 var(--_border),
        0 20px 40px -12px rgba(${shadowInk},0.55),
        inset 0 -3px 0 var(--_accent);
      opacity: 0.92;
    }
    @media (prefers-reduced-motion: reduce) {
      .mushi-trigger, .mushi-trigger-face { transition: none !important; }
      .mushi-trigger::before,
      .mushi-trigger::after { animation: none; }
      /* No sliding: the tucked tab only fades. */
      .mushi-trigger.edge-tab.tucked .mushi-trigger-face { transform: none !important; }
    }

    @keyframes mushi-pulse {
      0%, 100% { opacity: 1; }
      70%  { opacity: 0.5; }
    }
    @keyframes mushi-pulse-ring {
      0%   { transform: scale(1); opacity: 1; }
      70%  { transform: scale(3.667); opacity: 0; }
      100% { transform: scale(1); opacity: 0; }
    }

    /* ── Panel (Plan 018 §1) ─────────────────────────────────────────
       Neutral by default: the host's font, system Canvas/CanvasText, and an
       accent that falls back to the ink colour. Every colour reads a
       --mushi-* token the host can set on :root or #mushi-mushi-widget. One
       accent-filled action per view. */
    .mushi-panel {
      position: fixed;
      /* One screen (ADR 0141), wide enough for a 3-column grid of a host's
         own tiles and a one-line header, without an inner scroll. */
      width: calc(${panelWidth}px + 60px);
      max-width: calc(100vw - 32px);
      max-height: min(calc(${panelMaxHeight}px + 160px), calc(100dvh - var(--_room, 96px) - var(--mushi-keyboard-inset, 0px)));
      background: var(--_bg);
      color: var(--_fg);
      /* WCAG 1.4.11: the panel edge reads at 3:1 on a page of its own colour
         (38% ink: about 3.6:1 on white, 3.2:1 on near-black). --mushi-border wins. */
      border: 1px solid var(--mushi-border, color-mix(in oklab, var(--_fg) 38%, var(--_bg)));
      border-radius: var(--_radius);
      box-shadow: var(--_shadow);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      transform-origin: var(--mushi-origin, bottom right);
    }
    .mushi-panel.open { animation: mushi-open 180ms cubic-bezier(.2,.8,.2,1) both; }
    .mushi-panel.closed { display: none; }
    .mushi-panel.mushi-swap .mushi-scroll, .mushi-panel.mushi-swap .mushi-footer { animation: mushi-fade 120ms ease-out both; }
    @keyframes mushi-open { from { opacity: 0; transform: translateY(8px); } }
    @keyframes mushi-fade { from { opacity: 0; } }
    .mushi-panel.bottom-right {
      bottom: var(--mushi-panel-bottom, calc(var(--mushi-bottom, ${gutter}px) + ${panelLauncherGap}px));
      right: var(--mushi-right, calc(${gutter}px + env(safe-area-inset-right, 0px)));
      --mushi-origin: bottom right;
    }
    .mushi-panel.bottom-left {
      bottom: var(--mushi-panel-bottom, calc(var(--mushi-bottom, ${gutter}px) + ${panelLauncherGap}px));
      left: var(--mushi-left, calc(${gutter}px + env(safe-area-inset-left, 0px)));
      --mushi-origin: bottom left;
    }
    .mushi-panel.top-right {
      top: var(--mushi-panel-top, calc(var(--mushi-top, ${gutter}px) + ${panelLauncherGap}px));
      right: var(--mushi-right, calc(${gutter}px + env(safe-area-inset-right, 0px)));
      --mushi-origin: top right;
    }
    .mushi-panel.top-left {
      top: var(--mushi-panel-top, calc(var(--mushi-top, ${gutter}px) + ${panelLauncherGap}px));
      left: var(--mushi-left, calc(${gutter}px + env(safe-area-inset-left, 0px)));
      --mushi-origin: top left;
    }
    /* data-lift (keyboard open, or a short screen such as a phone on its side): sit just above the edge, use its height. */
    .mushi-panel:where([data-lift]) { --_room: 16px; top: auto !important; bottom: calc(var(--mushi-keyboard-inset, 0px) + 8px) !important; }
    [data-lift] .mushi-header { flex: none; min-height: 0; padding-block: 0; }
    [data-lift] .mushi-footer { padding-block: 6px; }
    [data-lift] .mushi-textarea { min-height: 60px; }
    /* data-tight (little room): the answers become one row that scrolls sideways, so the text box stays on screen. */
    [data-tight] .mushi-feeling .mushi-chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: thin; margin: 0 -16px; padding: 3px 16px; }
    [data-tight] .mushi-feeling .mushi-chip { flex: none; }
    /* Phones: a bottom sheet across the full width. */
    @media (max-width: ${panelSheetBreakpoint}px) {
      .mushi-panel {
        left: 0 !important;
        right: 0 !important;
        top: auto !important;
        width: 100% !important;
        max-width: 100% !important;
        max-height: calc(100dvh - 24px - var(--mushi-keyboard-inset, 0px));
        border-radius: var(--_radius) var(--_radius) 0 0;
        bottom: var(--mushi-keyboard-inset, 0px) !important;
        padding-bottom: env(safe-area-inset-bottom, 0px);
      }
    }
    .mushi-panel :focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
    .mushi-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .mushi-notice:empty, .mushi-lead:empty, .mushi-meter:empty, .mushi-footer:empty, .mushi-brand:empty { display: none; }
    .mushi-outdated { margin: 8px 12px 0; padding: 8px 10px; border-radius: 8px; background: var(--_surface); font-size: 12px; }

    .mushi-header { position: relative; z-index: 2; display: flex; align-items: center; gap: 6px; min-height: 56px; padding: 6px 6px 6px 16px; border-bottom: 1px solid var(--_border); }
    /* The picked type tints the header: a 3px stripe and its icon badge. */
    .mushi-panel[data-cat] .mushi-header { box-shadow: inset 0 3px 0 var(--_cat); }
    .mushi-header-type { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; border-radius: 8px; background: var(--_cat-wash-strong); color: var(--_cat-ink); }
    .mushi-title { flex: 1 1 auto; min-width: 3em; margin: 0; font-size: 16px; font-weight: 600; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mushi-beta-chip { flex: none; min-height: 24px; padding: 2px 7px; border: 1px solid var(--_border); border-radius: 6px; background: var(--_surface); color: var(--_fg); font: inherit; font-size: 11px; font-weight: 700; letter-spacing: .06em; }
    .mushi-beta-chip:hover, .mushi-beta-chip[aria-expanded="true"] { border-color: var(--_fg); }
    .mushi-beta-pop { position: absolute; left: 12px; right: 12px; top: calc(100% + 4px); z-index: 3; display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: var(--_bg); border: 1px solid var(--_border); border-radius: 10px; box-shadow: var(--_shadow); font-size: 13px; line-height: 1.45; }
    .mushi-beta-pop p { margin: 0; }
    /* Phone sheet: the header keeps its one-line title by dropping the icon badge (the stripe still shows the type). */
    @media (max-width: ${panelSheetBreakpoint}px) {
      .mushi-header { gap: 4px; padding-left: 12px; }
      .mushi-header-type, .mushi-header-host-icon { display: none; }
      .mushi-header .mushi-pill-btn { padding: 0 10px; }
    }
    .mushi-title:focus { outline: none; }
    .mushi-header-host-icon { width: 20px; height: 20px; margin-right: 8px; border-radius: 4px; object-fit: contain; }
    .mushi-header .mushi-icon-btn:first-child { margin-left: -10px; }
    .mushi-header .mushi-icon-btn:last-child { margin-right: -4px; }
    .mushi-beta-receipt { display: flex; flex-direction: column; gap: 2px; align-items: center; }
    .mushi-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 44px; min-height: 44px; border: 0; border-radius: 10px; background: none; color: var(--_muted); font: inherit; font-size: 17px; }
    .mushi-icon-btn:hover { background: var(--_surface); color: var(--_fg); }
    .mushi-pill-btn { display: inline-flex; align-items: center; gap: 6px; flex: none; min-height: 44px; padding: 0 12px; border: 1px solid var(--_border); border-radius: 999px; background: none; color: var(--_fg); font: inherit; font-size: 13px; white-space: nowrap; }
    .mushi-pill-btn:hover { background: var(--_surface); }
    .mushi-badge { padding: 1px 7px; border-radius: 999px; background: var(--_fg); color: var(--_bg); font-size: 11px; font-weight: 600; }
    .mushi-menu-wrap { position: relative; }
    .mushi-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 2; display: flex; flex-direction: column; min-width: 210px; padding: 4px; background: var(--_bg); border: 1px solid var(--_border); border-radius: 10px; box-shadow: var(--_shadow); }
    .mushi-menu-item { min-height: 44px; padding: 0 12px; border: 0; border-radius: 8px; background: none; color: var(--_fg); font: inherit; text-align: left; }
    .mushi-menu-item:hover { background: var(--_surface); }

    .mushi-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 12px; padding: 12px 16px 16px; scrollbar-width: thin; }
    .mushi-lead, .mushi-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .mushi-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 10px 12px 12px 16px; border-top: 1px solid var(--_border); }
    /* One icon line in the footer; the full sentence is its tooltip and the screen-reader text. */
    .mushi-privacy { display: inline-flex; align-items: center; gap: 6px; flex: 1; min-width: 0; font-size: 12px; color: var(--_muted); }
    .mushi-privacy .mushi-ico { width: 14px; height: 14px; }
    .mushi-privacy-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; min-width: 0; overflow: hidden; overflow-wrap: anywhere; line-height: 1.3; }
    .mushi-submit .mushi-ico { width: 16px; height: 16px; stroke-width: 2.4; }
    .mushi-brand-footer { padding: 6px 12px 8px; text-align: center; font-size: 11px; color: var(--_muted); }
    .mushi-brand-link { color: inherit; text-decoration: none; }
    .mushi-brand-link:hover { text-decoration: underline; }

    .mushi-textarea, .mushi-input { width: 100%; border: 1px solid var(--_border); border-radius: 10px; background: var(--_bg); color: var(--_fg); font: inherit; font-size: 16px; }
    .mushi-textarea { display: block; min-height: 88px; max-height: 40vh; padding: 12px; line-height: 1.35; resize: vertical; }
    .mushi-input { flex: 1; min-width: 0; min-height: 44px; padding: 10px 12px; resize: none; }
    .mushi-textarea:focus, .mushi-input:focus { outline: 2px solid var(--_accent); outline-offset: 1px; border-color: transparent; }
    .mushi-textarea::placeholder, .mushi-input::placeholder { font-size: 14px; color: var(--_muted); opacity: 1; }
    .mushi-ico { flex: none; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .mushi-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .mushi-chip { min-height: 44px; padding: 0 14px; border: 1px solid var(--_border); border-radius: 999px; background: none; color: var(--_fg); font: inherit; font-size: 13px; }
    .mushi-chip:hover { background: var(--_surface); }
    .mushi-chip[aria-checked="true"] { background: var(--_fg); border-color: var(--_fg); color: var(--_bg); }
    .mushi-chip-sm { padding: 0 12px; font-size: 12px; }
    /* Intent sub-chips take the picked type's colour. */
    .mushi-intents .mushi-chip { border-color: var(--_cat, var(--_border)); }
    .mushi-intents .mushi-chip:hover { background: var(--_cat-wash, var(--_surface)); }
    .mushi-intents .mushi-chip[aria-checked="true"] { background: var(--_cat, var(--_fg)); border-color: var(--_cat, var(--_fg)); color: var(--_bg); }
    /* The optional "What happened?" question over its choices (ADR 0131). */
    .mushi-feeling { display: flex; flex-direction: column; gap: 6px; }
    /* ① What were you trying to do: one line, never stretched by the column. */
    .mushi-trying { flex: none; }

    /* ── Report-type tiles (ADR 0070): one tap, colour + icon first ── */
    .mushi-tile { --_cat: ${neutral.solid}; --_cat-ink: ${neutral.ink}; }
    .mushi-tile, .mushi-panel[data-cat] { --_cat-wash: color-mix(in srgb, var(--_cat) ${washPct}%, transparent); --_cat-wash-strong: color-mix(in srgb, var(--_cat) ${strongPct}%, transparent); }
    ${typeVars}
    .mushi-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .mushi-tile { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-width: 0; min-height: 78px; padding: 10px 4px 8px; border: 1px solid var(--_cat); border-radius: 12px; background: var(--_cat-wash); color: var(--_fg); font: inherit; font-size: 13px; font-weight: 600; line-height: 1.2; text-align: center; overflow-wrap: anywhere; transition: background-color ${durInstant}ms ease-out, transform ${durInstant}ms ease-out; }
    .mushi-tile:hover { background: var(--_cat-wash-strong); }
    .mushi-tile:active { transform: scale(.97); }
    .mushi-tile[aria-checked="true"] { background: var(--_cat-wash-strong); box-shadow: 0 0 0 1px var(--_cat), inset 0 0 0 1px var(--_cat); }
    .mushi-tile-ico { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 10px; background: var(--_bg); color: var(--_cat-ink); }
    .mushi-tile-ico .mushi-ico { width: 22px; height: 22px; }
    .mushi-tile[data-category="other"] .mushi-tile-ico .mushi-ico { stroke-width: 3.4; }
    .mushi-tile[aria-checked="true"] .mushi-tile-ico { background: var(--_cat); color: var(--_bg); }
    .mushi-tile-emoji { font-size: 20px; line-height: 1; }
    .mushi-tile-check { position: absolute; top: 5px; right: 5px; display: none; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; background: var(--_cat); color: var(--_bg); }
    .mushi-tile-check .mushi-ico { width: 12px; height: 12px; stroke-width: 3; }
    .mushi-tile[aria-checked="true"] .mushi-tile-check { display: inline-flex; }

    /* ── Length meter under the textarea (its own region: typing never
       re-renders the textarea, so IME composition survives) ── */
    .mushi-meter { display: flex; justify-content: flex-end; margin-top: -6px; }
    .mushi-count { display: inline-flex; align-items: center; gap: 6px; min-height: 20px; font-size: 12px; color: var(--_muted); }
    .mushi-count.ok { color: var(--_ok); }
    .mushi-count.ok .mushi-ico { width: 16px; height: 16px; stroke-width: 2.6; }
    .mushi-count.nudge { color: var(--_err); font-weight: 600; }
    .mushi-count.shake { animation: mushi-nudge 320ms ease-out; }
    .mushi-count-max { margin-left: 6px; font-variant-numeric: tabular-nums; }
    .mushi-panel.mushi-nudge .mushi-textarea, .mushi-panel.mushi-nudge .mushi-trying { border-color: var(--_err); outline-color: var(--_err); }
    @keyframes mushi-nudge { 25% { transform: translateX(-3px); } 75% { transform: translateX(3px); } }

    /* ── Attachments: icon tools, the screenshot as a thumbnail ── */
    .mushi-attachments { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .mushi-tool { position: relative; display: inline-flex; align-items: center; justify-content: center; flex: none; width: 44px; height: 44px; padding: 0; border: 1px solid var(--_border); border-radius: 10px; background: var(--_surface); color: var(--_fg); font: inherit; }
    .mushi-tool:hover { border-color: var(--_muted); }
    .mushi-tool .mushi-ico { width: 20px; height: 20px; }
    .mushi-tool.active { border-color: var(--_ok); color: var(--_ok); }
    .mushi-tool.error { border-color: var(--_err); color: var(--_err); }
    .mushi-tool[disabled] { cursor: progress; opacity: .75; }
    .mushi-tool-badge { position: absolute; top: -5px; right: -5px; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; background: var(--_ok); color: var(--_bg); }
    .mushi-tool-badge .mushi-ico { width: 10px; height: 10px; stroke-width: 3.4; }
    .mushi-attach-btn { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 1px solid var(--_border); border-radius: 10px; background: var(--_surface); color: var(--_fg); font: inherit; font-size: 13px; }
    .mushi-attach-btn:hover { border-color: var(--_muted); }
    .mushi-attach-btn.active { border-color: var(--_ok); }
    .mushi-screenshot-preview { display: flex; align-items: center; gap: 8px; flex: 0 1 auto; min-width: 0; margin: 0; }
    .mushi-screenshot-preview.open { flex-direction: column; align-items: stretch; width: 100%; }
    .mushi-thumb { position: relative; flex: none; padding: 0; border: 1px solid var(--_ok); border-radius: 8px; background: var(--_surface); line-height: 0; overflow: visible; cursor: zoom-in; }
    .mushi-thumb img { display: block; width: 64px; height: 44px; border-radius: 7px; object-fit: cover; }
    .mushi-shot-tools { display: flex; align-items: center; gap: 6px; }
    .mushi-screenshot-preview.open .mushi-thumb { cursor: zoom-out; }
    .mushi-screenshot-preview.open .mushi-thumb img { width: 100%; height: auto; max-height: 40vh; object-fit: contain; }
    .mushi-screenshot-preview figcaption { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 13px; }
    .mushi-screenshot-hint { font-size: 12px; color: var(--_muted); }
    .mushi-annotate-host { width: 100%; }
    .mushi-annotate-host:empty { display: none; }
    .mushi-note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--_muted); }
    .mushi-error-inline, .mushi-warn { color: var(--_err); }
    .mushi-screenshot-review { color: var(--_fg); font-weight: 600; }
    .mushi-empty { margin: 0; padding: 24px 8px; text-align: center; color: var(--_muted); }
    .mushi-link-btn { min-height: 24px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: start; text-decoration: underline; text-underline-offset: 2px; }
    .mushi-btn, .mushi-submit { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 16px; border-radius: 10px; font: inherit; font-size: 14px; font-weight: 500; }
    .mushi-btn { border: 1px solid var(--_border); background: none; color: var(--_fg); }
    .mushi-btn:hover { background: var(--_surface); }
    .mushi-submit { min-width: 88px; padding: 0 20px; border: 0; background: var(--_accent); color: var(--_accent-fg); font-weight: 600; }
    .mushi-submit:hover { filter: brightness(1.08); }
    .mushi-submit:dir(rtl) .mushi-ico { transform: scaleX(-1); }
    .mushi-submit[aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
    /* Send stays enabled (NN/g: no disabled submit); below the minimum it only looks lighter and the meter says why. */
    .mushi-submit[data-ready="false"] { background: color-mix(in oklab, var(--_accent) 72%, var(--_bg)); }
    .mushi-submit[aria-busy="true"], .mushi-btn[aria-busy="true"] { cursor: progress; opacity: .75; }
    .mushi-check { display: flex; align-items: center; gap: 10px; min-height: 44px; font-size: 14px; cursor: pointer; }
    .mushi-check input { width: 18px; height: 18px; margin: 0; accent-color: var(--_fg); }
    .mushi-inline-form { display: flex; gap: 8px; width: 100%; }
    .mushi-optins { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; width: 100%; margin-top: 4px; text-align: left; }
    .mushi-beta-strip { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-radius: 10px; background: var(--_surface); font-size: 13px; }
    .mushi-beta-strip p { margin: 0; }
    .mushi-beta-perks, .mushi-changelog ul { margin: 0; padding-left: 18px; font-size: 12px; }
    .mushi-changelog summary { font-size: 12px; color: var(--_muted); cursor: pointer; }
    .mushi-spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; vertical-align: -2px; animation: mushi-spin .8s linear infinite; }
    @keyframes mushi-spin { to { transform: rotate(360deg); } }

    .mushi-success { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 0 4px; text-align: center; }
    /* A check that draws itself in the success colour (ADR 0070), then the words. */
    .mushi-success-stamp { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 72px; height: 72px; color: var(--_ok); }
    .mushi-success-stamp svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    .mushi-success-stamp circle { fill: color-mix(in oklab, var(--_ok) 10%, transparent); stroke: currentColor; stroke-width: 4; stroke-dasharray: 280; stroke-dashoffset: 280; transform: rotate(-90deg); transform-origin: center; animation: mushi-ring 480ms ease-out 60ms forwards; }
    .mushi-success-check { fill: none; stroke: currentColor; stroke-width: 7; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 62; stroke-dashoffset: 62; animation: mushi-ring 300ms ease-out 460ms forwards; }
    @keyframes mushi-ring { to { stroke-dashoffset: 0; } }
    .mushi-success-title { margin: 0; font-size: 18px; font-weight: 700; }
    .mushi-success-meta { font-size: 12px; color: var(--_muted); }
    .mushi-success-receipt { display: flex; flex-direction: column; align-items: center; gap: 6px; }
    .mushi-success-sla { display: inline-flex; align-items: center; gap: 6px; margin: 0; padding: 6px 12px; border-radius: 999px; background: color-mix(in oklab, var(--_ok) 12%, var(--_bg)); color: var(--_fg); font-size: 13px; text-align: left; }
    .mushi-success-sla .mushi-ico { width: 16px; height: 16px; color: var(--_ok); }
    .mushi-success-receipt-id { min-height: 24px; padding: 2px 6px; border: 1px dashed var(--_border); border-radius: 6px; background: none; color: inherit; font-family: ui-monospace, monospace; font-size: 12px; }
    .mushi-success-rewards { width: 100%; }
    .mushi-success-pts-award { font-size: 20px; font-weight: 700; }
    .mushi-tier-bar-track { height: 4px; margin: 6px 0; border-radius: 2px; background: var(--_surface); overflow: hidden; }
    .mushi-tier-bar-fill { height: 100%; background: var(--_fg); transform-origin: left; transform: scaleX(var(--mushi-tier-pct, 0)); }

    .mushi-report-list, .mushi-thread, .mushi-assistant-log { display: flex; flex-direction: column; gap: 8px; }
    .mushi-report-row { display: flex; flex-direction: column; gap: 4px; width: 100%; min-height: 56px; padding: 10px 12px; border: 1px solid var(--_border); border-radius: 10px; background: none; color: var(--_fg); font: inherit; text-align: left; }
    button.mushi-report-row:hover { background: var(--_surface); }
    .mushi-report-row.unread { box-shadow: inset 3px 0 0 var(--_fg); }
    .mushi-row-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .mushi-row-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
    .mushi-row-when, .mushi-row-meta, .mushi-event time, .mushi-bubble time { font-size: 12px; color: var(--_muted); }
    .mushi-row-when { flex: none; }
    .mushi-row-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mushi-row-news { font-size: 13px; }
    .unread .mushi-row-title, .unread .mushi-row-news { font-weight: 600; }
    .mushi-roadmap-row .mushi-btn { align-self: flex-start; }
    /* Tone text leans 15% toward the ink so every pill clears 4.5:1 on its tint. */
    .mushi-pill { flex: none; display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; line-height: 1.5; white-space: nowrap; }
    .mushi-tone-neutral, .mushi-tone-muted { background: var(--_surface); color: var(--_muted); }
    .mushi-tone-info { background: ${statusSent.bg}; color: color-mix(in oklab, ${statusSent.fg} 85%, var(--_fg)); }
    .mushi-tone-attention { background: ${statusReview.bg}; color: color-mix(in oklab, ${statusReview.fg} 85%, var(--_fg)); }
    .mushi-tone-progress { background: ${statusFixing.bg}; color: color-mix(in oklab, ${statusFixing.fg} 85%, var(--_fg)); }
    .mushi-tone-success, .mushi-tone-success-muted { background: ${statusFixed.bg}; color: color-mix(in oklab, ${statusFixed.fg} 85%, var(--_fg)); }
    .mushi-skeleton { display: flex; flex-direction: column; gap: 8px; }
    .mushi-skeleton span { height: 14px; border-radius: 6px; background: var(--_surface); animation: mushi-shimmer 1.2s ease-in-out infinite alternate; }
    .mushi-skeleton span:nth-child(2) { width: 82%; }
    .mushi-skeleton span:nth-child(3) { width: 58%; }
    @keyframes mushi-shimmer { to { opacity: .45; } }

    .mushi-thread-summary { display: flex; flex-direction: column; gap: 6px; padding: 12px; border-radius: 10px; background: var(--_surface); }
    .mushi-card-status, .mushi-summary-text { margin: 0; }
    .mushi-summary-text { font-size: 14px; white-space: pre-wrap; word-break: break-word; }
    .mushi-card-thumb { align-self: flex-start; max-width: 100%; max-height: 160px; border-radius: 8px; object-fit: contain; }
    .mushi-timeline { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .mushi-event { display: flex; justify-content: space-between; gap: 8px; padding-left: 10px; border-left: 2px solid var(--_border); font-size: 12px; color: var(--_muted); }
    .mushi-event time, .mushi-bubble time { flex: none; }
    .mushi-bubble, .mushi-assistant-msg { display: flex; flex-direction: column; gap: 2px; max-width: 88%; padding: 8px 12px; border-radius: 12px; background: var(--_surface); white-space: pre-wrap; word-break: break-word; }
    .mushi-bubble.dev, .mushi-assistant-msg.dev { align-self: flex-start; border: 1px solid var(--_border); border-bottom-left-radius: 4px; background: none; }
    .mushi-bubble.mine, .mushi-assistant-msg.mine { align-self: flex-end; border-bottom-right-radius: 4px; background: color-mix(in oklab, var(--_fg) 9%, var(--_bg)); }
    .mushi-bubble strong { font-size: 12px; }
    .mushi-bubble p { margin: 0; font-size: 14px; }
    .mushi-bubble-state { font-size: 11px; color: var(--_muted); }
    .mushi-verify { display: flex; gap: 8px; width: 100%; }
    .mushi-verify .mushi-btn { flex: 1; }
    .mushi-thread-composer { display: flex; align-items: flex-end; gap: 8px; width: 100%; }
    .mushi-reply { max-height: 104px; overflow-y: auto; }
    .mushi-send { min-width: 44px; padding: 0; font-size: 18px; }
    .mushi-thread-action-error { width: 100%; margin: 0; font-size: 12px; }
    .mushi-assistant-greeting { margin: 0; color: var(--_muted); }
    .mushi-ai-notice { margin: 0; font-size: 12px; line-height: 1.45; font-weight: 600; color: var(--_fg); }

    .mushi-lb { margin: 0; padding: 0; list-style: none; }
    .mushi-lb-row { display: flex; align-items: center; gap: 10px; min-height: 40px; border-bottom: 1px solid var(--_border); font-size: 13px; }
    .mushi-lb-row.me { font-weight: 600; }
    .mushi-xapp-group { display: flex; flex-direction: column; gap: 6px; }
    .mushi-xapp-app-name { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 12px; font-weight: 600; color: var(--_muted); }
    .mushi-app-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 22px; height: 22px; border: 1px solid var(--_border); border-radius: 6px; background: var(--_surface); overflow: hidden; }
    .mushi-app-icon-img { display: block; width: 16px; height: 16px; object-fit: contain; }
    .mushi-app-icon-initials { font-size: 9px; font-weight: 700; line-height: 1; color: var(--_muted); }

    /* ── Update toast (§4.2) — near the launcher, once per session ── */
    .mushi-toast { position: fixed; display: flex; align-items: center; gap: 6px; max-width: min(380px, calc(100vw - 32px)); padding: 6px 6px 6px 14px; background: var(--_bg); color: var(--_fg); border: 1px solid var(--_border); border-radius: 12px; box-shadow: var(--_shadow); font-size: 14px; animation: mushi-open 180ms ease-out both; }
    .mushi-toast span { display: flex; flex-direction: column; flex: 1; min-width: 0; }
    .mushi-toast strong { font-weight: 600; }
    .mushi-toast small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--_muted); }
    .mushi-toast .mushi-btn { padding: 0 12px; }
    .mushi-toast.bottom-right, .mushi-toast.bottom-left { bottom: calc(var(--mushi-bottom, calc(${gutter}px + env(safe-area-inset-bottom, 0px))) + var(--_gap, ${panelLauncherGap}px)); }
    .mushi-toast.top-right, .mushi-toast.top-left { top: calc(var(--mushi-top, calc(${gutter}px + env(safe-area-inset-top, 0px))) + var(--_gap, ${panelLauncherGap}px)); }
    .mushi-toast.bottom-right, .mushi-toast.top-right, .mushi-toast.banner-top, .mushi-toast.banner-bottom { right: var(--mushi-right, ${gutter}px); }
    .mushi-toast.bottom-left, .mushi-toast.top-left { left: var(--mushi-left, ${gutter}px); }
    .mushi-toast.banner-top { top: calc(var(--mushi-banner-offset, ${bannerHeight}px) + 12px); }
    .mushi-toast.banner-bottom { bottom: max(var(--mushi-banner-offset, ${bannerHeight}px) + 12px, var(--mushi-bottom, 0px)); }

    /* ─── Banner launcher (trigger: 'banner') ─────────────────────────────── */

    .mushi-banner {
      position: fixed;
      left: 0;
      right: 0;
      /* min-height (not fixed height) + border-box so the safe-area padding
         below extends the bar into the notch/home-indicator zone instead of
         letting content bleed under the status bar (mobile safe-area bleed
         fix — Workstream C). Horizontal padding also clears the left/right
         insets for landscape notches. */
      box-sizing: border-box;
      min-height: ${bannerHeight}px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 0 calc(16px + env(safe-area-inset-right, 0px)) 0 calc(16px + env(safe-area-inset-left, 0px));
      font-family: ${fontMono};
      font-size: 12px;
      letter-spacing: 0.04em;
      white-space: nowrap;
      overflow: hidden;
      z-index: var(--mushi-banner-z, ${zBanner});
      animation: mushi-banner-slide-in ${durPanel}ms ${easeStamp} both;
    }

    .mushi-banner.top    { top: 0; padding-top: env(safe-area-inset-top, 0px); }
    .mushi-banner.bottom { bottom: 0; padding-bottom: env(safe-area-inset-bottom, 0px); }

    /* --- neon variant (electric lime — dev / beta tool aesthetic) --- */
    .mushi-banner.neon {
      background: ${neonBannerBg};
      color: ${neonBannerFg};
      border-bottom: 1.5px solid ${neonBannerBorder};
    }
    .mushi-banner.neon.bottom {
      border-top: 1.5px solid ${neonBannerBorder};
      border-bottom: none;
    }
    .mushi-banner.neon .mushi-banner-btn {
      background: rgba(0,0,0,0.14);
      color: ${neonBannerFg};
      border: 1px solid rgba(0,0,0,0.22);
    }
    .mushi-banner.neon .mushi-banner-btn:hover {
      background: rgba(0,0,0,0.22);
    }

    /* --- brand variant (widgetAccent — editorial, app-quality) --- */
    .mushi-banner.brand {
      background: ${widgetAccent};
      color: ${brandBannerFg};
      border-bottom: 1.5px solid ${brandBannerBorder};
    }
    .mushi-banner.brand.bottom {
      border-top: 1.5px solid ${brandBannerBorder};
      border-bottom: none;
    }
    .mushi-banner.brand .mushi-banner-btn {
      background: ${brandBannerFg};
      color: ${brandBannerBtnFg};
      border: 1px solid ${brandBannerFg};
    }
    .mushi-banner.brand .mushi-banner-btn:hover {
      opacity: 0.85;
    }

    /* --- subtle variant (frosted-glass, muted — least disruptive) ---
       Uses the widget's own paper colour at high opacity + backdrop-blur so
       it blends with the host app while remaining legible. The previous 4-6%
       opacity values were effectively invisible — users could not distinguish
       the banner from the page content below it. */
    .mushi-banner.subtle {
      background: ${isDark ? 'rgba(15,14,12,0.88)' : 'rgba(248,244,237,0.92)'};
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: ${ink};
      border-bottom: 1px solid ${ruleStrong};
    }
    .mushi-banner.subtle.bottom {
      border-top: 1px solid ${ruleStrong};
      border-bottom: none;
    }
    .mushi-banner.subtle .mushi-banner-btn {
      background: ${isDark ? 'rgba(242,235,221,0.10)' : 'rgba(14,13,11,0.08)'};
      color: ${ink};
      border: 1px solid ${ruleStrong};
    }
    .mushi-banner.subtle .mushi-banner-btn:hover {
      background: ${isDark ? 'rgba(242,235,221,0.18)' : 'rgba(14,13,11,0.14)'};
    }


    /* Rich layout — pill + message + flat text actions (admin BetaBanner parity) */
    .mushi-banner--rich {
      justify-content: space-between;
      gap: 12px;
      min-height: ${bannerHeight}px;
      height: auto;
      padding: 4px 12px 4px 16px;
      white-space: normal;
    }
    .mushi-banner-body {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1;
      min-width: 0;
      overflow: hidden;
    }
    .mushi-banner-pill {
      display: inline-flex;
      flex-shrink: 0;
      align-items: center;
      padding: 1px 6px;
      border-radius: 3px;
      border: 1px solid currentColor;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      opacity: 0.92;
    }
    .mushi-banner.neon .mushi-banner-pill {
      border-color: rgba(10,26,10,0.45);
      background: rgba(10,26,10,0.12);
    }
    .mushi-banner.brand .mushi-banner-pill {
      border-color: rgba(255,255,255,0.45);
      background: rgba(255,255,255,0.14);
    }
    .mushi-banner.subtle .mushi-banner-pill {
      border-color: ${ruleStrong};
      background: ${isDark ? 'rgba(242,235,221,0.08)' : 'rgba(14,13,11,0.06)'};
    }
    .mushi-banner-message {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.3;
      opacity: 0.9;
    }
    .mushi-banner-actions {
      display: inline-flex;
      align-items: center;
      gap: 0;
      /* Shrinkable + swipe-scrollable so a long action row can never push
         past the viewport edge (dismiss sits outside this nav). */
      flex-shrink: 1;
      min-width: 0;
      overflow-x: auto;
      scrollbar-width: none;
      font-size: 11px;
    }
    .mushi-banner-actions::-webkit-scrollbar { display: none; }
    @media (max-width: ${panelSheetBreakpoint}px) {
      /* Phones: keep only the primary bug CTA (+ dismiss outside the nav). */
      .mushi-banner-actions .mushi-banner-extra { display: none; }
    }
    .mushi-banner-link {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border: none;
      background: transparent;
      color: inherit;
      font: inherit;
      letter-spacing: inherit;
      text-decoration: none;
      opacity: 0.88;
      transition: opacity ${durInstant}ms ${easeStamp};
      flex-shrink: 0;
    }
    .mushi-banner-link:hover { opacity: 1; }
    .mushi-banner-link:focus-visible {
      outline: 2px solid ${widgetAccent};
      outline-offset: 2px;
      border-radius: 2px;
    }
    .mushi-banner-divider {
      opacity: 0.28;
      padding: 0 1px;
      user-select: none;
      flex-shrink: 0;
    }
    .mushi-banner--rich .mushi-banner-dismiss {
      margin-left: 4px;
    }

    .mushi-banner-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 10px;
      border-radius: 3px;
      font: inherit;
      letter-spacing: inherit;
      transition: opacity ${durInstant}ms ${easeStamp};
      flex-shrink: 0;
      height: 24px;
      line-height: 1;
    }
    .mushi-banner-btn:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -4px;
    }

    .mushi-banner-dismiss {
      background: transparent !important;
      border: none !important;
      opacity: 0.65;
      font-size: 14px;
      line-height: 1;
      padding: 4px 8px;
      margin-left: auto;
      flex-shrink: 0;
      color: inherit;
      border-radius: 3px;
      transition: opacity ${durInstant}ms ${easeStamp};
    }
    .mushi-banner-dismiss:hover {
      opacity: 1;
      background: rgba(0,0,0,0.12) !important;
    }
    .mushi-banner.neon .mushi-banner-dismiss:hover { background: rgba(0,0,0,0.18) !important; }

    /* "My reports" link in the simple (non-rich) banner layout */
    .mushi-banner-my-reports {
      background: transparent;
      border: none;
      font-size: 11px;
      font-family: ${fontMono};
      opacity: 0.75;
      color: inherit;
      padding: 2px 6px;
      border-radius: 3px;
      white-space: nowrap;
      flex-shrink: 0;
      transition: opacity ${durInstant}ms ${easeStamp};
      margin-left: 4px;
    }
    .mushi-banner-my-reports:hover {
      opacity: 1;
      background: rgba(0,0,0,0.10);
    }
    .mushi-banner.neon .mushi-banner-my-reports:hover { background: rgba(0,0,0,0.18); }

    @keyframes mushi-banner-slide-in {
      from { transform: translateY(calc(-1 * 100%)); opacity: 0.5; }
      to   { transform: translateY(0);               opacity: 1;   }
    }
    .mushi-banner.bottom {
      animation-name: mushi-banner-slide-in-bottom;
    }
    @keyframes mushi-banner-slide-in-bottom {
      from { transform: translateY(100%); opacity: 0.5; }
      to   { transform: translateY(0);   opacity: 1;   }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.001ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.001ms !important;
      }
      .mushi-success-stamp circle, .mushi-success-check { stroke-dashoffset: 0; }
      .mushi-count.shake, .mushi-tile:active { animation: none; transform: none; }
    }
    /* High contrast drops our colours: keep Send and the picked answer visible. */
    @media (forced-colors: active) {
      .mushi-submit, [aria-checked="true"] { forced-color-adjust: none; background: Highlight !important; color: HighlightText !important; }
    }
    @media print { :host { display: none; } }
  `;
}
