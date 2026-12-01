/**
 * FILE: packages/web/src/capture-mode.ts
 * PURPOSE: The SDK's capture switch. When Mushi takes a screenshot of the
 *          app for its Screens review (a website check through Firecrawl, or
 *          a phone capture on an emulator), the report sheet must never be in
 *          the picture: on 1 Dec 2026 three stored pictures of one check
 *          showed the "Send feedback" sheet over the page, and the review
 *          blamed the app for it.
 *
 *          Read once, at init. On when any of these says so:
 *            - `window.__MUSHI_CAPTURE__ === true` (set by the capture before
 *              the page's scripts run, or by a test harness);
 *            - `sessionStorage['mushi:capture'] === '1'` (kept across the
 *              app's own navigations in that tab);
 *            - the page address carries `mushi_monitor` (every Firecrawl load
 *              Mushi makes of an app carries it; server monitor-url.ts).
 *          In capture mode the widget is mounted hidden, never opens, and no
 *          automatic prompt (rage click, long task, failed requests) runs.
 */

/** @internal Exported for tests only. */
export const CAPTURE_STORAGE_KEY = 'mushi:capture'
const MONITOR_PARAM = 'mushi_monitor'

/** Pure over its inputs: whether this page load is one of Mushi's own captures. */
export function readCaptureMode(
  w: { __MUSHI_CAPTURE__?: unknown; location?: { search?: string; href?: string }; sessionStorage?: Pick<Storage, 'getItem' | 'setItem'> } | undefined = typeof window !== 'undefined' ? (window as unknown as Record<string, never>) : undefined,
): boolean {
  if (!w) return false
  let on = w.__MUSHI_CAPTURE__ === true
  if (!on) {
    try {
      on = w.sessionStorage?.getItem(CAPTURE_STORAGE_KEY) === '1'
    } catch {
      // Storage can throw (a sandboxed frame, Safari private mode).
    }
  }
  if (!on) {
    try {
      on = new URLSearchParams(w.location?.search ?? '').has(MONITOR_PARAM)
    } catch {
      on = false
    }
  }
  if (on) {
    try {
      w.sessionStorage?.setItem(CAPTURE_STORAGE_KEY, '1')
    } catch {
      // Best effort: this load is in capture mode either way.
    }
  }
  return on
}
