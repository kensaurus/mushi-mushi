/**
 * FILE: apps/admin/src/lib/routeViews.ts
 * PURPOSE: Which console pages people open, at most one event per page per
 *          day per browser (ADR 0075 §3: every Lab gets a use counter, and a
 *          Lab nobody uses for 90 days leaves the product).
 *
 * Until 2026-12-06 the console recorded no page views at all, so the
 * housekeeping audit had to judge pages by the rows their tables gained. This
 * sends `route_viewed` through trackAdHoc (the self project's product events),
 * with these limits because production runs on a small database:
 *
 *   - the route PATTERN only (`/reports/:id`), never an id, a slug, a query
 *     string or a hash;
 *   - once per pattern per UTC day per browser (deduped in localStorage), so a
 *     busy day is a handful of rows, not one per navigation;
 *   - people only: a browser driven by automation (`navigator.webdriver`,
 *     which agent tabs declare) sends nothing;
 *   - signed-in console pages only; the sign-in and email flows are skipped;
 *   - the SDK's own opt-outs (disabled, Do Not Track, consent) still apply,
 *     because the event goes through trackAdHoc.
 *
 * If storage can't be read or written the event is NOT sent: without the
 * daily dedupe it could be sent on every navigation.
 */

import { trackAdHoc } from './track'

export const ROUTE_VIEW_EVENT = 'route_viewed'
const STORAGE_KEY = 'mushi:route-viewed:v1'

/** Pages that are sign-in, email or payout-return flows (an app's end user, lib/payoutSetupReturn.ts), not console pages. */
const SKIPPED_PREFIXES = ['/login', '/signup', '/reset-password', '/auth/', '/email/', '/invite/', '/cli-auth', '/mcp-auth', '/docs-bridge', '/rewards/payout/']

const UUID_LIKE = /^[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i
const HEX_ID = /^[0-9a-f]{8,}$/i
const NUMERIC = /^\d+$/

/**
 * The route pattern for a pathname: ids, numbers, team slugs and anything
 * long or address-like become placeholders. Null for flows that are not
 * console pages.
 * @internal Exported for tests.
 */
export function routePattern(pathname: string): string | null {
  const clean = (pathname.split(/[?#]/)[0] ?? '/').replace(/\/+$/, '') || '/'
  if (SKIPPED_PREFIXES.some((p) => clean === p.replace(/\/$/, '') || clean.startsWith(p))) return null
  const parts = clean.split('/')
  const out = parts.map((seg, i) => {
    if (i === 0 || seg === '') return seg
    // /org/:slug/settings/...: the slug is a team name.
    if (i === 2 && parts[1] === 'org') return ':slug'
    if (UUID_LIKE.test(seg) || HEX_ID.test(seg) || NUMERIC.test(seg)) return ':id'
    if (seg.length > 40 || seg.includes('@') || seg.includes('.') || /%[0-9a-f]{2}/i.test(seg)) return ':id'
    return seg
  })
  return out.join('/') || '/'
}

/**
 * True when an automation tool drives this browser (agent tabs declare it).
 * @internal Exported for tests.
 */
export function isAutomatedBrowser(nav: Pick<Navigator, 'webdriver'> | undefined = globalThis.navigator): boolean {
  return nav?.webdriver === true
}

type DayLog = { day: string; routes: string[] }

/**
 * Records `pattern` for today's UTC date and answers whether it is the first
 * time today. A storage failure answers false (do not send).
 * @internal Exported for tests.
 */
export function firstViewToday(pattern: string, now: Date, storage: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    const day = now.toISOString().slice(0, 10)
    let log: DayLog = { day, routes: [] }
    const raw = storage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DayLog>
      if (parsed && parsed.day === day && Array.isArray(parsed.routes)) log = { day, routes: parsed.routes.filter((r) => typeof r === 'string') }
    }
    if (log.routes.includes(pattern)) return false
    log.routes.push(pattern)
    storage.setItem(STORAGE_KEY, JSON.stringify(log))
    return true
  } catch {
    return false
  }
}

/** Send one `route_viewed` for this pathname if today's first view by a person. */
export function recordRouteView(
  pathname: string,
  deps: {
    now?: Date
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null
    nav?: Pick<Navigator, 'webdriver'>
    send?: (name: typeof ROUTE_VIEW_EVENT, props: { route: string }) => void
  } = {},
): boolean {
  try {
    if (isAutomatedBrowser(deps.nav)) return false
    const pattern = routePattern(pathname)
    if (!pattern) return false
    const storage = deps.storage === undefined ? globalThis.localStorage : deps.storage
    if (!storage) return false
    if (!firstViewToday(pattern, deps.now ?? new Date(), storage)) return false
    ;(deps.send ?? ((name, props) => trackAdHoc(name, props)))(ROUTE_VIEW_EVENT, { route: pattern })
    return true
  } catch {
    return false
  }
}
