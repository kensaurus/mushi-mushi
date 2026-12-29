/**
 * FILE: packages/server/supabase/functions/_shared/sdk-config.ts
 * PURPOSE: Pure, dependency-free SDK config normalization logic.
 *
 * OVERVIEW:
 *   Single source of truth for the SDK-facing config shape, consumed by both
 *   the runtime `GET /v1/sdk/config` endpoint (routes/public.ts) and the
 *   admin console's `GET/PUT /v1/admin/projects/:id/sdk-config` endpoint
 *   (routes/settings-research.ts) via the re-export in api/helpers.ts.
 *
 *   This used to be forked: routes/public.ts carried a local shadow copy
 *   with explicit-only emission (correct for the SDK runtime merge) while
 *   api/helpers.ts always emitted column defaults (correct-looking for the
 *   admin console, but actually just stale) AND was missing
 *   `reporterNotificationsEnabled` entirely in the public.ts copy — so
 *   turning off reporter notifications in the console never actually
 *   stopped the live SDK from polling. Extracted here, with zero external
 *   imports, specifically so it can be unit-tested without a Deno/network
 *   dependency graph — do not add imports to this file; add a new _shared
 *   module and pass data in instead.
 *
 * DEPENDENCIES: none (intentionally pure).
 */

export const SDK_WIDGET_POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export const SDK_WIDGET_THEMES = ['auto', 'light', 'dark', 'inherit'] as const;
const SDK_SCREENSHOT_MODES = ['on-report', 'auto', 'off'] as const;
const SDK_NATIVE_TRIGGER_MODES = ['shake', 'button', 'both', 'none'] as const;
const SDK_WIDGET_LAUNCHERS = ['auto', 'banner', 'edge-tab', 'attach', 'manual', 'hidden'] as const;
const SDK_BANNER_VARIANTS = ['neon', 'brand', 'subtle'] as const;
const SDK_BANNER_POSITIONS = ['top', 'bottom'] as const;

export interface SdkConfigRow {
  project_id?: string;
  sdk_config_enabled?: boolean | null;
  /** Journey optimizer: on-demand recording window end (ADR 0058). */
  journey_recording_until?: string | null;
  journey_recording_sample?: number | null;
  sdk_widget_position?: string | null;
  sdk_widget_theme?: string | null;
  sdk_widget_trigger_text?: string | null;
  /**
   * Widget accent (brand colour), lowercase `#rrggbb`; NULL = auto (match the
   * host site). Migration 20261122120000_sdk_widget_accent.sql.
   */
  sdk_widget_accent?: string | null;
  /** Launcher mode: 'auto' (FAB), 'banner', 'edge-tab', 'attach', 'manual', 'hidden'. */
  sdk_widget_launcher?: string | null;
  /** CSS selector of the host button when the launcher is 'attach' (20261004120000). */
  sdk_widget_attach_selector?: string | null;
  /** Banner strip variant when launcher is 'banner'. */
  sdk_banner_variant?: string | null;
  /** Banner strip position. */
  sdk_banner_position?: string | null;
  /** Banner bug CTA label override. */
  sdk_banner_bug_cta?: string | null;
  /** Whether to show the feature-request CTA in the banner. */
  sdk_banner_feature_cta?: boolean | null;
  /** Rich banner body copy (Beta announcement line). */
  sdk_banner_message?: string | null;
  /** Rich banner pill label (e.g. Beta). */
  sdk_banner_label?: string | null;
  /**
   * Screenshot privacy caption control. NULL = use the SDK default caption,
   * '' (empty) = hide the caption (maps to `false`), any other string = custom
   * caption copy. Surfaces in the widget block as `screenshotSensitiveHint`.
   */
  sdk_screenshot_sensitive_hint?: string | null;
  sdk_capture_console?: boolean | null;
  sdk_capture_network?: boolean | null;
  sdk_capture_performance?: boolean | null;
  sdk_capture_screenshot?: string | null;
  sdk_capture_element_selector?: boolean | null;
  sdk_native_trigger_mode?: string | null;
  sdk_min_description_length?: number | null;
  sdk_config_updated_at?: string | null;
  reporter_notifications_enabled?: boolean | null;
  /**
   * "Bug reports by Mushi" footer override (20260921000006). NULL = plan
   * default, resolved by the caller (_shared/brand-footer.ts) and passed in
   * as `brandFooterDefault` — this module stays pure.
   */
  widget_brand_footer?: boolean | null;
  // Workstream E — page-aware assistant.
  assistant_enabled?: boolean | null;
  assistant_label?: string | null;
  assistant_greeting?: string | null;
  assistant_suggestions?: unknown;
  reporter_email_enabled?: boolean | null;
  reporter_push_enabled?: boolean | null;
}

/**
 * Every `project_settings` column the console's GET/PUT
 * `/v1/admin/projects/:id/sdk-config` reads back through normalizeSdkConfig.
 * One list for both routes: the PUT used to `.select()` a hand-written list
 * that omitted `sdk_screenshot_sensitive_hint`, so a saved privacy caption
 * never read back and the next save of any other field wiped it (QA #29).
 * sdk-config-columns.test.ts fails if a widget/capture/native column that
 * normalizeSdkConfig reads is missing here.
 */
export const SDK_CONFIG_CONSOLE_COLUMNS = [
  'project_id',
  'sdk_config_enabled',
  'sdk_widget_position',
  'sdk_widget_theme',
  'sdk_widget_trigger_text',
  'sdk_widget_accent',
  'sdk_widget_launcher',
  'sdk_widget_attach_selector',
  'sdk_banner_variant',
  'sdk_banner_position',
  'sdk_banner_bug_cta',
  'sdk_banner_feature_cta',
  'sdk_banner_message',
  'sdk_banner_label',
  'sdk_screenshot_sensitive_hint',
  'sdk_capture_console',
  'sdk_capture_network',
  'sdk_capture_performance',
  'sdk_capture_screenshot',
  'sdk_capture_element_selector',
  'sdk_native_trigger_mode',
  'sdk_min_description_length',
  'sdk_config_updated_at',
  'widget_brand_footer',
] as const;

/** {@link SDK_CONFIG_CONSOLE_COLUMNS} as a PostgREST `select` string. */
export const SDK_CONFIG_CONSOLE_SELECT = SDK_CONFIG_CONSOLE_COLUMNS.join(', ');

/** The newest column; reads fall back without it while its migration is pending. */
export const SDK_WIDGET_ACCENT_COLUMN = 'sdk_widget_accent';

/**
 * True when a PostgREST/Postgres error says `sdk_widget_accent` does not
 * exist yet (migration 20261122120000 not applied). The SDK config routes
 * then re-read without it, so deploying `api` first never 500s
 * GET /v1/sdk/config for every installed widget.
 */
export function isMissingAccentColumn(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  const msg = String(error.message ?? '');
  return (
    (error.code === '42703' || error.code === 'PGRST204' || /does not exist|could not find/i.test(msg)) &&
    msg.includes(SDK_WIDGET_ACCENT_COLUMN)
  );
}

/** A select list without the accent column (see {@link isMissingAccentColumn}). */
export function withoutAccentColumn(select: string): string {
  return select
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c && c !== SDK_WIDGET_ACCENT_COLUMN)
    .join(', ');
}

/**
 * A colour the console, MCP or CLI may store as the widget accent, as
 * lowercase `#rrggbb`: `#rgb` or `#rrggbb`, with or without the `#`. Anything
 * else (names, rgb(), alpha) is null: the column holds one exact colour so
 * the server can promise the contrast of the text drawn on it.
 */
export function parseAccentColour(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(raw)) return `#${raw}`;
  if (/^[0-9a-f]{3}$/.test(raw)) return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
  return null;
}

function relativeLuminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The lowest text-on-accent contrast the server serves (WCAG large text / UI). */
export const MIN_ACCENT_TEXT_CONTRAST = 3;

/**
 * Text colour for a button filled with `accent`: black or white, whichever
 * reads better. The better of the two is never under about 4.6:1 for any
 * colour, so the {@link MIN_ACCENT_TEXT_CONTRAST} floor always holds; `ok`
 * says so explicitly for callers that show the number.
 */
export function accentInk(accent: string): { ink: '#000000' | '#ffffff'; ratio: number; ok: boolean } {
  const onBlack = contrastRatio(accent, '#000000');
  const onWhite = contrastRatio(accent, '#ffffff');
  const ink = onBlack >= onWhite ? '#000000' : '#ffffff';
  const ratio = Math.round(Math.max(onBlack, onWhite) * 100) / 100;
  return { ink, ratio, ok: ratio >= MIN_ACCENT_TEXT_CONTRAST };
}

function oneOf<T extends readonly string[]>(
  value: unknown,
  allowed: T,
  fallback: T[number],
): T[number] {
  return isOneOf(value, allowed) ? (value as T[number]) : fallback;
}

function isOneOf<T extends readonly string[]>(value: unknown, allowed: T): value is T[number] {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Single source of truth for the SDK-facing config shape — see file header.
 *
 * Widget/capture fields follow an explicit-only emission rule: a value equal
 * to the column default means "the console never configured this" and is
 * omitted, so the SDK's runtime merge cannot clobber host-wired config. This
 * is what restored host-set `trigger: 'banner'` — an always-emitted default
 * `launcher: 'auto'` used to override it and the top banner vanished. The
 * admin console's `fromRemoteConfig()` already treats every widget/capture
 * field as optional (`remote.widget?.x ?? DEFAULT_SDK_CONFIG.x`), so this is
 * safe for both consumers.
 */
export interface NormalizeSdkConfigOptions {
  /**
   * Plan-derived default for the brand footer (true for free cloud tiers).
   * Emitted as `widget.brandFooter` when the column is NULL; omitted when
   * the caller does not know the plan (pure unit tests, older callers).
   */
  brandFooterDefault?: boolean | null;
  /** RESEND_API_KEY and RESEND_FROM_EMAIL are set (the caller checks env). */
  emailProviderConfigured?: boolean;
  /** VAPID public key when Web Push is configured, else null. */
  vapidPublicKey?: string | null;
  /** Clock for the journey recording window (tests). */
  now?: Date;
  /**
   * ADR 0122: the widget switch, from {@link widgetPauseFrom}. Emitted as
   * `paused` only when on; left out when off or unread (fail open).
   */
  widgetPause?: SdkWidgetPause | null;
  /**
   * The app's "Count visits" switch. False emits `countVisits: false` and no
   * recording window; left out otherwise (count-visits.ts).
   */
  countVisits?: boolean;
}

export function normalizeSdkConfig(row?: SdkConfigRow | null, opts: NormalizeSdkConfigOptions = {}) {
  return {
    enabled: row?.sdk_config_enabled ?? true,
    version: row?.sdk_config_updated_at ?? null,
    // This server reads an encoded body (ADR 0155); an SDK sends that form only when it knows.
    encodedBody: true,
    widget: {
      // Growth loop footer: explicit column wins, then the plan default. The
      // host's MIT `brandFooter` config is a hard override on the client.
      ...(typeof row?.widget_brand_footer === 'boolean'
        ? { brandFooter: row.widget_brand_footer }
        : typeof opts.brandFooterDefault === 'boolean'
          ? { brandFooter: opts.brandFooterDefault }
          : {}),
      ...(isOneOf(row?.sdk_widget_position, SDK_WIDGET_POSITIONS) &&
      row?.sdk_widget_position !== 'bottom-right'
        ? { position: row.sdk_widget_position }
        : {}),
      ...(isOneOf(row?.sdk_widget_theme, SDK_WIDGET_THEMES) && row?.sdk_widget_theme !== 'auto'
        ? { theme: row.sdk_widget_theme }
        : {}),
      ...(row?.sdk_widget_trigger_text ? { triggerText: row.sdk_widget_trigger_text } : {}),
      // Brand colour: only when the console set one (NULL = the widget keeps
      // matching the host page), always with the text colour the server
      // checked against it, so the Send label never drops under 3:1.
      ...accentFields(row?.sdk_widget_accent),
      ...(isOneOf(row?.sdk_widget_launcher, SDK_WIDGET_LAUNCHERS) &&
      row?.sdk_widget_launcher !== 'auto'
        ? { launcher: row.sdk_widget_launcher }
        : {}),
      // QA bug 121: 'attach' and its selector used to be dropped on save.
      ...(row?.sdk_widget_attach_selector ? { attachToSelector: row.sdk_widget_attach_selector } : {}),
      ...(isOneOf(row?.sdk_banner_variant, SDK_BANNER_VARIANTS) && row?.sdk_banner_variant !== 'brand'
        ? { bannerVariant: row.sdk_banner_variant }
        : {}),
      ...(isOneOf(row?.sdk_banner_position, SDK_BANNER_POSITIONS) && row?.sdk_banner_position !== 'top'
        ? { bannerPosition: row.sdk_banner_position }
        : {}),
      ...(row?.sdk_banner_bug_cta != null ? { bannerBugCta: row.sdk_banner_bug_cta } : {}),
      ...(row?.sdk_banner_feature_cta === false ? { bannerFeatureCta: false } : {}),
      ...(row?.sdk_banner_message != null ? { bannerMessage: row.sdk_banner_message } : {}),
      ...(row?.sdk_banner_label != null ? { bannerLabel: row.sdk_banner_label } : {}),
      // Only surface the hint when the console has set it (non-null), so an
      // unset column never overrides a host-configured value. '' → false
      // (hide caption); any other string → custom caption.
      ...(row?.sdk_screenshot_sensitive_hint != null
        ? {
            screenshotSensitiveHint:
              row.sdk_screenshot_sensitive_hint === '' ? false : row.sdk_screenshot_sensitive_hint,
          }
        : {}),
    },
    // Capture flags are emitted ONLY when they differ from the platform
    // default. The columns are NOT NULL with defaults, so "equals the
    // default" is the only available signal for "the console never
    // configured this". Emitting defaults unconditionally clobbered
    // host-wired features through the SDK's runtime merge (e.g. a host with
    // `capture: { elementSelector: true }` got a dead Select Element button
    // because the untouched console row emitted `false`). Values that differ
    // from the default — including the privacy-critical `screenshot: 'off'`
    // — are always emitted and stay authoritative.
    capture: {
      ...(row?.sdk_capture_console === false ? { console: false } : {}),
      ...(row?.sdk_capture_network === false ? { network: false } : {}),
      ...(row?.sdk_capture_performance === true ? { performance: true } : {}),
      ...(isOneOf(row?.sdk_capture_screenshot, SDK_SCREENSHOT_MODES) &&
      row?.sdk_capture_screenshot !== 'on-report'
        ? { screenshot: row.sdk_capture_screenshot }
        : {}),
      ...(row?.sdk_capture_element_selector === true ? { elementSelector: true } : {}),
    },
    native: {
      triggerMode: oneOf(row?.sdk_native_trigger_mode, SDK_NATIVE_TRIGGER_MODES, 'both'),
      minDescriptionLength: Math.max(0, Math.min(1000, row?.sdk_min_description_length ?? 20)),
    },
    reporterNotificationsEnabled: row?.reporter_notifications_enabled !== false,
    // ADR 0122: the widget switch. Only the versions travel; the reason a person
    // wrote stays in the console (any holder of the public SDK key reads this).
    ...(opts.widgetPause ? { paused: { versions: opts.widgetPause.versions } } : {}),
    // Journey optimizer (ADR 0058): an open recording window, read only by
    // SDKs running `trackSessions: 'on-demand'`. Omitted when closed, so a
    // closed window costs the SDK nothing to check.
    ...(opts.countVisits === false ? { countVisits: false } : journeyRecording(row, opts.now ?? new Date())),
    // Plan 018 §4.1 opt-in channels. A channel is offered to reporters only
    // when the project turned it on AND the server can actually send it, so
    // the widget never shows a checkbox that leads nowhere.
    reporter: {
      emailEnabled: row?.reporter_email_enabled === true && opts.emailProviderConfigured === true,
      pushEnabled: row?.reporter_push_enabled === true && Boolean(opts.vapidPublicKey),
      vapidPublicKey: row?.reporter_push_enabled === true && opts.vapidPublicKey ? opts.vapidPublicKey : null,
    },
    // Workstream E — page-aware assistant. `enabled` gates the "Ask" tab in
    // the widget; greeting/suggestions are display-only. The knowledge
    // corpus and LLM keys never leave the server (POST /v1/sdk/assistant).
    assistant: {
      enabled: row?.assistant_enabled ?? false,
      label:
        typeof row?.assistant_label === 'string' && row.assistant_label.trim()
          ? row.assistant_label.trim().slice(0, 24)
          : 'Ask',
      greeting: typeof row?.assistant_greeting === 'string' ? row.assistant_greeting.slice(0, 400) : null,
      suggestions: Array.isArray(row?.assistant_suggestions)
        ? (row.assistant_suggestions as unknown[])
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim().slice(0, 120))
            .slice(0, 6)
        : [],
    },
  };
}

/** One automation_switches row's widget columns (ADR 0122); project_id null = the platform row. */
export interface WidgetSwitchRow {
  project_id: string | null;
  widget_paused?: boolean | null;
  widget_paused_versions?: string[] | null;
}

/** The widget pause an SDK should obey: every version (versions null) or the listed ones. */
export interface SdkWidgetPause {
  versions: string[] | null;
}

/** One SDK version as the switch stores it: 1.42.0 or 1.42.0-next.1. */
export const SDK_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/;

/**
 * The pause from the platform row and the app's row. Any row paused for every
 * version pauses every version; otherwise the listed versions add up. Null
 * when neither row pauses the widget.
 */
export function widgetPauseFrom(rows: readonly WidgetSwitchRow[] | null | undefined): SdkWidgetPause | null {
  const paused = (rows ?? []).filter((r) => r.widget_paused === true);
  if (paused.length === 0) return null;
  if (paused.some((r) => !Array.isArray(r.widget_paused_versions) || r.widget_paused_versions.length === 0)) return { versions: null };
  const versions = [...new Set(paused.flatMap((r) => r.widget_paused_versions ?? []).filter((v) => SDK_VERSION_RE.test(v)))].slice(0, 40);
  return versions.length ? { versions } : { versions: null };
}

/**
 * The body of PUT …/safety/widget (and the platform route), or the problem in
 * plain words. `paused` is required, so a missing flag is never read as "off".
 * No versions = every version; turning the widget back on drops the list.
 */
export function parseWidgetSwitch(
  body: Record<string, unknown>,
): { ok: true; value: { paused: boolean; versions: string[] | null; reason: string } } | { ok: false; message: string } {
  if (typeof body.paused !== 'boolean') return { ok: false, message: 'paused must be true or false.' };
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5) return { ok: false, message: 'Say why in a few words (at least 5 characters).' };
  let versions: string[] | null = null;
  if (body.paused && body.versions != null) {
    if (!Array.isArray(body.versions)) return { ok: false, message: 'versions must be a list like ["1.42.0"].' };
    const list = [...new Set(body.versions.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))];
    if (list.length > 20) return { ok: false, message: 'List at most 20 versions, or none to pause every version.' };
    const bad = list.find((v) => !SDK_VERSION_RE.test(v));
    if (bad !== undefined) return { ok: false, message: `"${bad.slice(0, 40)}" is not a version like 1.42.0.` };
    versions = list.length ? list : null;
  }
  return { ok: true, value: { paused: body.paused, versions, reason: reason.slice(0, 500) } };
}

function accentFields(value: unknown): { accent?: string; accentText?: string } {
  const accent = parseAccentColour(value);
  if (!accent) return {};
  const { ink, ok } = accentInk(accent);
  return ok ? { accent, accentText: ink } : {};
}

/**
 * Values in an SDK config update that coerceSdkConfigUpdate would otherwise
 * drop silently, as plain sentences. The console only sends valid values;
 * MCP and CLI callers get a 400 naming the field instead of a "Saved" that
 * changed nothing.
 */
export function sdkConfigUpdateErrors(body: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (body.widget !== undefined && body.widget !== null && !isRecord(body.widget)) {
    errors.push('widget must be an object.');
  }
  const widget = isRecord(body.widget) ? body.widget : {};
  const check = (key: string, allowed: readonly string[]) => {
    const v = widget[key];
    if (v !== undefined && v !== null && !isOneOf(v, allowed)) {
      errors.push(`widget.${key} must be one of ${allowed.join(', ')}.`);
    }
  };
  check('position', SDK_WIDGET_POSITIONS);
  check('theme', SDK_WIDGET_THEMES);
  check('launcher', SDK_WIDGET_LAUNCHERS);
  const accent = widget.accent;
  if (accent !== undefined && accent !== null && accent !== '' && accent !== 'auto' && !parseAccentColour(accent)) {
    errors.push('widget.accent must be a hex colour like #3b5bdb, or "auto" to match the site.');
  }
  if (widget.triggerText !== undefined && widget.triggerText !== null && typeof widget.triggerText !== 'string') {
    errors.push('widget.triggerText must be text (up to 24 characters) or null.');
  }
  return errors;
}

export function coerceSdkConfigUpdate(body: Record<string, unknown>): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  const widget = isRecord(body.widget) ? body.widget : {};
  const capture = isRecord(body.capture) ? body.capture : {};
  const native = isRecord(body.native) ? body.native : {};

  if (typeof body.enabled === 'boolean') updates.sdk_config_enabled = body.enabled;
  if (isOneOf(widget.position, SDK_WIDGET_POSITIONS)) updates.sdk_widget_position = widget.position;
  if (isOneOf(widget.theme, SDK_WIDGET_THEMES)) updates.sdk_widget_theme = widget.theme;
  if (typeof widget.triggerText === 'string') {
    const trimmed = widget.triggerText.trim();
    updates.sdk_widget_trigger_text = trimmed ? trimmed.slice(0, 24) : null;
  } else if (widget.triggerText === null) {
    updates.sdk_widget_trigger_text = null;
  }
  if (isOneOf(widget.launcher, SDK_WIDGET_LAUNCHERS)) updates.sdk_widget_launcher = widget.launcher;
  // accent: a hex colour stores it; null, '' or 'auto' clears it (auto =
  // match the site). An unparseable colour changes nothing here: the routes
  // reject it first through sdkConfigUpdateErrors.
  if (widget.accent === null || widget.accent === '' || widget.accent === 'auto') {
    updates.sdk_widget_accent = null;
  } else {
    const accent = parseAccentColour(widget.accent);
    if (accent) updates.sdk_widget_accent = accent;
  }
  if (typeof widget.attachToSelector === 'string') {
    const trimmed = widget.attachToSelector.trim();
    updates.sdk_widget_attach_selector = trimmed ? trimmed.slice(0, 200) : null;
  } else if (widget.attachToSelector === null) {
    updates.sdk_widget_attach_selector = null;
  }
  if (isOneOf(widget.bannerVariant, SDK_BANNER_VARIANTS)) updates.sdk_banner_variant = widget.bannerVariant;
  if (isOneOf(widget.bannerPosition, SDK_BANNER_POSITIONS)) updates.sdk_banner_position = widget.bannerPosition;
  if (typeof widget.bannerBugCta === 'string') {
    const trimmed = widget.bannerBugCta.trim();
    updates.sdk_banner_bug_cta = trimmed ? widget.bannerBugCta.slice(0, 60) : null;
  } else if (widget.bannerBugCta === null) {
    // The console sends null when the field is cleared; without this branch
    // the old custom label survived every save (QA #259).
    updates.sdk_banner_bug_cta = null;
  }
  if (typeof widget.bannerFeatureCta === 'boolean') updates.sdk_banner_feature_cta = widget.bannerFeatureCta;
  // brandFooter: true/false = explicit override, null = back to the plan default.
  if (typeof widget.brandFooter === 'boolean') updates.widget_brand_footer = widget.brandFooter;
  else if (widget.brandFooter === null) updates.widget_brand_footer = null;
  if (typeof widget.bannerMessage === 'string') {
    const trimmed = widget.bannerMessage.trim();
    updates.sdk_banner_message = trimmed ? trimmed.slice(0, 240) : null;
  } else if (widget.bannerMessage === null) {
    updates.sdk_banner_message = null;
  }
  if (typeof widget.bannerLabel === 'string') {
    const trimmed = widget.bannerLabel.trim();
    updates.sdk_banner_label = trimmed ? trimmed.slice(0, 24) : null;
  } else if (widget.bannerLabel === null) {
    updates.sdk_banner_label = null;
  }
  // screenshotSensitiveHint: boolean | string | null.
  //   true  → NULL  (use the SDK's localized default caption)
  //   false → ''    (hide the caption; normalizeSdkConfig maps '' back to false)
  //   string → custom caption (empty/whitespace falls back to NULL = default)
  //   null  → NULL  (clear the override)
  if (typeof widget.screenshotSensitiveHint === 'boolean') {
    updates.sdk_screenshot_sensitive_hint = widget.screenshotSensitiveHint ? null : '';
  } else if (typeof widget.screenshotSensitiveHint === 'string') {
    const trimmed = widget.screenshotSensitiveHint.trim();
    updates.sdk_screenshot_sensitive_hint = trimmed ? trimmed.slice(0, 200) : null;
  } else if (widget.screenshotSensitiveHint === null) {
    updates.sdk_screenshot_sensitive_hint = null;
  }
  if (typeof capture.console === 'boolean') updates.sdk_capture_console = capture.console;
  if (typeof capture.network === 'boolean') updates.sdk_capture_network = capture.network;
  if (typeof capture.performance === 'boolean')
    updates.sdk_capture_performance = capture.performance;
  if (isOneOf(capture.screenshot, SDK_SCREENSHOT_MODES))
    updates.sdk_capture_screenshot = capture.screenshot;
  if (typeof capture.elementSelector === 'boolean')
    updates.sdk_capture_element_selector = capture.elementSelector;
  if (isOneOf(native.triggerMode, SDK_NATIVE_TRIGGER_MODES))
    updates.sdk_native_trigger_mode = native.triggerMode;
  if (Number.isFinite(native.minDescriptionLength)) {
    updates.sdk_min_description_length = Math.max(
      0,
      Math.min(1000, Math.round(Number(native.minDescriptionLength))),
    );
  }
  updates.sdk_config_updated_at = new Date().toISOString();
  return updates;
}

/** The open journey recording window, or nothing. */
export function journeyRecording(
  row: Pick<SdkConfigRow, 'journey_recording_until' | 'journey_recording_sample'> | null | undefined,
  now: Date,
): { journeys?: { recordUntil: string; sampleRate: number } } {
  const until = row?.journey_recording_until ? Date.parse(row.journey_recording_until) : NaN;
  if (!Number.isFinite(until) || until <= now.getTime()) return {};
  const raw = Number(row?.journey_recording_sample);
  const sampleRate = Number.isFinite(raw) && raw > 0 ? Math.min(1, raw) : 0.1;
  return { journeys: { recordUntil: new Date(until).toISOString(), sampleRate } };
}
