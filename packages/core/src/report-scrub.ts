/**
 * FILE: packages/core/src/report-scrub.ts
 * PURPOSE: The last scrub before a report leaves the SDK or is stored to send later. Every path builds
 * its report its own way and scrubs as it goes; this runs once more on the whole report, inside
 * `submitReport` and before the offline queue stores it, so a path that forgot (or a host's
 * `beforeSend` that added text) is still covered. Scrubbing twice changes nothing.
 *
 * Kept as the host sent it: who the report is about (`metadata.user`, `userId`, `userEmail`,
 * `userName`), which the console shows on purpose, and the screenshot and replay, which are pictures
 * and DOM, filtered by the private markers before they are made.
 */
import { createPiiScrubber, scrubIds, scrubUrl } from './pii-scrubber';
import type { MushiDiscoveryEventPayload, MushiReport } from './types';

const IDENTITY = new Set(['user', 'userId', 'userEmail', 'userName']);
let scrubber: ReturnType<typeof createPiiScrubber> | undefined;
/** An address quoted in text: a description or a console line can carry `?code=` or `?token=`. */
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>]+/gi;
/** Text scrubbed, addresses in it too. One scrubber for the whole report: building one compiles every pattern. */
const scrubPii = (text: string): string => (scrubber ??= createPiiScrubber()).scrub(text).replace(URL_IN_TEXT, (u) => scrubUrl(u));

/**
 * What JSON would send for `v`, its text scrubbed. Past 8 levels (no real payload) a value is dropped, never sent
 * unscrubbed. `toJSON` (a Date, a URL, a host's own) is called here, once, as JSON does: left for later it would add
 * text after this scrub, so a function is dropped too. A value that throws is lost alone, not the report.
 */
function deep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return scrubPii(v);
  if (typeof v === 'function') return undefined;
  if (!v || typeof v !== 'object') return v;
  if (depth > 7) return undefined;
  try {
    const { toJSON } = v as { toJSON?: unknown };
    const o: unknown = typeof toJSON === 'function' ? toJSON.call(v) : v;
    if (!o || typeof o !== 'object') return deep(o, depth + 1);
    if (Array.isArray(o)) return o.map((x) => deep(x, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) out[k] = deep(x, depth + 1);
    return out;
  } catch {
    return undefined;
  }
}

/** A copy of `report` with every text field scrubbed, identity kept. */
export function scrubReport(report: MushiReport): MushiReport {
  const r = { ...report, description: scrubPii(report.description ?? '') };
  if (r.userIntent) r.userIntent = scrubPii(r.userIntent);
  const env = r.environment;
  if (env) r.environment = { ...env, url: scrubUrl(env.url), ...(env.referrer ? { referrer: scrubUrl(env.referrer) } : {}) };
  if (r.consoleLogs) r.consoleLogs = r.consoleLogs.map((c) => ({ ...c, message: scrubPii(c.message), ...(c.stack ? { stack: scrubPii(c.stack) } : {}) }));
  if (r.networkLogs) r.networkLogs = r.networkLogs.map((n) => ({ ...n, url: scrubUrl(n.url), ...(n.error ? { error: scrubPii(n.error) } : {}) }));
  if (r.timeline) r.timeline = r.timeline.map((t) => ({ ...t, payload: deep(t.payload) as Record<string, unknown> }));
  if (r.breadcrumbs) r.breadcrumbs = deep(r.breadcrumbs) as typeof r.breadcrumbs;
  // Host-set names (a tag, a class, an id): an email or a key goes, IDs stay.
  if (r.userCategory) r.userCategory = scrubIds(r.userCategory);
  if (r.tags) r.tags = Object.fromEntries(Object.entries(r.tags).map(([k, v]) => [k, typeof v === 'string' ? scrubIds(v) : v]));
  if (r.selectedElement) {
    const el = { ...r.selectedElement };
    if (el.textContent) el.textContent = scrubPii(el.textContent);
    for (const k of ['id', 'className', 'xpath', 'nearestTestid'] as const) if (typeof el[k] === 'string') el[k] = scrubIds(el[k]);
    if (el.route) el.route = scrubUrl(el.route);
    r.selectedElement = el;
  }
  if (r.metadata) {
    const m: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r.metadata)) m[k] = IDENTITY.has(k) ? v : deep(v, 1);
    r.metadata = m;
  }
  return r;
}

/** A copy of a page-inventory event with its page text and request paths scrubbed. */
export function scrubDiscovery(event: MushiDiscoveryEventPayload): MushiDiscoveryEventPayload {
  return {
    ...event,
    ...(event.page_title ? { page_title: scrubPii(event.page_title) } : {}),
    ...(event.dom_summary ? { dom_summary: scrubPii(event.dom_summary) } : {}),
    network_paths: (event.network_paths ?? []).map((p) => scrubUrl(p)),
  };
}
