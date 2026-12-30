/**
 * Public surface for the Mushi Mushi Capacitor plugin.
 *
 * The Capacitor bridge is intentionally thin — actual transport, queue, and
 * categorization live in `@mushi-mushi/core`. The native side only handles
 * shake detection, screenshot capture, and presenting the native bottom
 * sheet (when `useNativeWidget = true`); everything else flows through the
 * shared TS API client so behaviour is identical with the web SDK.
 */

export type MushiTriggerMode = 'shake' | 'button' | 'both' | 'none';
export type MushiTriggerInsetPreset = 'tabBarSafe' | 'dockSafe';

export const triggerInsetPresets: Record<
  MushiTriggerInsetPreset,
  { bottom: number; leading?: number; trailing?: number; start?: number; end?: number }
> = {
  tabBarSafe: { bottom: 72, trailing: 20, end: 20 },
  dockSafe: { bottom: 96, trailing: 20, end: 20 },
};

export interface MushiCapacitorPluginConfig {
  /** Project UUID from the Mushi admin console. */
  projectId: string;
  /** Mushi API key (`mushi_...`). Mint one in the admin console under Manage apps → New key. */
  apiKey: string;
  /**
   * Mushi API base URL. Defaults to the hosted Mushi API (the same default as
   * `@mushi-mushi/web`); set it only when self-hosting, e.g.
   * `https://xyz.supabase.co/functions/v1/api`.
   */
  endpoint?: string;
  /** Defaults to `'shake'`. */
  triggerMode?: MushiTriggerMode;
  /**
   * Defaults to `true`. Lets the native bottom sheet (`useNativeWidget`)
   * capture a screenshot when it opens; the reporter sees it there and can
   * remove it. `report()` never captures on its own: pass `screenshot`.
   */
  captureScreenshot?: boolean;
  /** Minimum description length in the widget. Mirrors the web SDK. */
  minDescriptionLength?: number;
  /**
   * When `true`, presents the native iOS/Android bottom sheet instead of
   * letting your Ionic/web layer render the report form.
   * Defaults to `false` (web widget).
   */
  useNativeWidget?: boolean;
  /** Theme overrides for the native bottom sheet. */
  theme?: { accentColor?: string; dark?: boolean };
  /** Native trigger offset in logical px/dp. Defaults keep the historical bottom-right button. */
  triggerInset?: { bottom?: number; leading?: number; trailing?: number; start?: number; end?: number };
  /** Convenience preset for common mobile shells; explicit `triggerInset` wins when both are provided. */
  triggerInsetPreset?: MushiTriggerInsetPreset;
}

export interface MushiCapacitorReport {
  description: string;
  category?: 'bug' | 'slow' | 'visual' | 'confusing' | string;
  metadata?: Record<string, unknown>;
  /**
   * A screenshot the reporter has seen in your form and chose to keep:
   * the `image` from `captureScreenshot()`. `report()` sends this and
   * nothing else; without it the report has no screenshot.
   */
  screenshot?: string;
}

export interface MushiCapacitorUser {
  id?: string;
  email?: string | null;
  name?: string | null;
  [key: string]: unknown;
}

export interface MushiCapacitorWidgetOptions {
  category?: 'bug' | 'slow' | 'visual' | 'confusing' | string;
  metadata?: Record<string, unknown>;
}

export interface MushiCapacitorBreadcrumb {
  timestamp?: number;
  category: 'navigation' | 'ui.tap' | 'console' | 'network' | 'lifecycle' | 'custom';
  level?: 'debug' | 'info' | 'warning' | 'error';
  message: string;
  data?: Record<string, string>;
}

export interface MushiCapacitorPlugin {
  /** Initialize the plugin. Idempotent. */
  configure(options: MushiCapacitorPluginConfig): Promise<void>;

  /** Submit a report immediately, flowing through the offline queue if the
   *  network is unreachable. */
  report(payload: MushiCapacitorReport): Promise<{ accepted: boolean }>;

  /** Capture a screenshot of the screen as base64 (JPEG on iOS and Android,
   *  a `data:` URL on the web fallback). Show it in your report form, let the
   *  reporter remove it, and pass what they keep as `report({ screenshot })`.
   *  Returns `null` when no screen can be captured. */
  captureScreenshot(): Promise<{ image: string | null }>;

  /** Present the native bottom-sheet widget. Resolves when the user
   *  dismisses or submits. */
  showWidget(options?: MushiCapacitorWidgetOptions): Promise<void>;

  /** Attach app/user identity to subsequent native reports. */
  setUser(payload: { user: MushiCapacitorUser | null }): Promise<void>;

  /**
   * Identify the current end user with a signed Mushi identity JWT minted by
   * the host server. The backend verifies the signature before trusting any
   * claim; this is the trust anchor for "My Reports", rewards, and the
   * per-user assistant index. Pass `{ token: null }` on logout.
   *
   * Browser only: on iOS and Android the call rejects ("not implemented").
   * Name the person with `setUser()` there.
   */
  identifyWithToken(payload: { token: string | null }): Promise<void>;

  /** Attach or clear a metadata key on subsequent native reports. */
  setMetadata(payload: { key: string; value?: unknown }): Promise<void>;

  /** Force a flush of the offline queue. */
  flushQueue(): Promise<{ delivered: number }>;

  /**
   * Append a breadcrumb to the native ring buffer. Mirrors `Mushi.addBreadcrumb()`
   * from the web SDK — the same 50-entry FIFO is flushed with every report.
   */
  addBreadcrumb(crumb: MushiCapacitorBreadcrumb): Promise<void>;

  /**
   * Return a snapshot of the current native breadcrumb ring buffer, oldest first.
   */
  getBreadcrumbs(): Promise<{ breadcrumbs: MushiCapacitorBreadcrumb[] }>;

  /** Listener API — fired on every successful report submission. */
  addListener(
    eventName: 'reportSubmitted',
    listenerFunc: (event: MushiCapacitorReport & { context: unknown }) => void,
  ): Promise<{ remove: () => Promise<void> }>;

  /** List the reporter's own reports (two-way inbox data API).
   *  Browser only: on iOS and Android the call rejects ("not implemented"). */
  listMyReports(): Promise<{ reports: Array<Record<string, unknown>> }>;

  /** List comments visible to the reporter on a report.
   *  Browser only: on iOS and Android the call rejects ("not implemented"). */
  listMyComments(options: { reportId: string }): Promise<{ comments: Array<Record<string, unknown>> }>;

  /** Post a reply or feedback signal on a report.
   *  Browser only: on iOS and Android the call rejects ("not implemented"). */
  replyToReport(options: {
    reportId: string;
    body?: string;
    feedbackSignal?: string;
  }): Promise<{ comment?: Record<string, unknown>; feedback?: Record<string, unknown> }>;

  /** Reporter-initiated regression reopen.
   *  Browser only: on iOS and Android the call rejects ("not implemented"). */
  reopenReport(options: { reportId: string; note?: string }): Promise<{ outcome: Record<string, unknown> }>;
}
