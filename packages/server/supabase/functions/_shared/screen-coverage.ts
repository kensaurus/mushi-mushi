/**
 * FILE: packages/server/supabase/functions/_shared/screen-coverage.ts
 * PURPOSE: Screens' coverage map (ADR 0137), the parts with no I/O: the
 *          coverage.json a worker's explore run uploads, checked field by
 *          field; the reconciliation of what the explorer reached against the
 *          app's code routes (from the worker's own clone), its sitemap and the
 *          routes real visitors opened; and the one-line summary.
 *
 *          A route is one row per route key (ids collapsed, query dropped, the
 *          app's base path taken off). A code route with a parameter
 *          (`/words/[id]`, `/team/:id`) is one row that collects every page
 *          like it ("1 of 214 pages like this").
 *
 *          Statuses are reasons a route was or was not seen, never new status
 *          words: the console shows them as ADR 0118's four words with the
 *          reason beside them. A page that is only in the sitemap is a public
 *          page, never "your app".
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

export const COVERAGE_STATUSES = [
  'reached',
  'redirected',
  'needs_sign_in',
  'needs_role',
  'needs_example',
  'not_found',
  'error',
  'orphan',
  'not_in_code',
  'not_tried',
] as const
export type CoverageStatus = (typeof COVERAGE_STATUSES)[number]

export type CoverageSource = 'code' | 'sitemap' | 'visitor' | 'explored'

const OUTCOMES = ['reached', 'redirected', 'needs_sign_in', 'forbidden', 'not_found', 'error', 'not_tried', 'same_as_another'] as const
type Outcome = (typeof OUTCOMES)[number]
const ORIGINS = ['start', 'code', 'sitemap', 'visitor', 'link', 'trigger', 'redirect'] as const
const KINDS = ['page', 'tab', 'dialog', 'menu', 'section'] as const

/** The server's caps on one upload; the worker caps the same (explore-plan.ts). */
export const COVERAGE_UPLOAD_MAX_ROUTES = 600
export const COVERAGE_UPLOAD_MAX_STATES = 600
export const COVERAGE_UPLOAD_MAX_SOURCES = 1000
/** Rows one run keeps, and click paths kept per row. */
export const COVERAGE_MAX_ROWS = 1000
export const COVERAGE_STATES_PER_ROW = 20

export interface UploadedRoute {
  path: string
  outcome: Outcome
  origin: (typeof ORIGINS)[number]
  linked: boolean
  finalPath: string | null
  reason: string | null
}

export interface UploadedState {
  path: string
  surfaceKey: string | null
  label: string
  kind: (typeof KINDS)[number]
  steps: string[]
}

export interface CoverageUpload {
  persona: { id: string | null; label: string } | null
  budget: { maxStates: number; maxDepth: number; minutes: number } | null
  stoppedBy: 'states' | 'time' | null
  codeRoutes: string[]
  sitemap: string[]
  routes: UploadedRoute[]
  states: UploadedState[]
}

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

const CONTROL_RE = /[\u0000-\u001f\u007f]/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PATH_RE = /^\/(?!\/)[^\s]{0,299}$/

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max && !CONTROL_RE.test(v) ? v.trim() : null)
const path = (v: unknown): string | null => {
  const t = text(v, 300)
  return t && PATH_RE.test(t) ? t : null
}

/** Pure: the uploaded coverage.json, checked; an error names the first part that is wrong, never a value. */
export function parseCoverageUpload(raw: unknown): Parsed<CoverageUpload> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Send { "coverage": <coverage.json> }.' }
  const f = raw as Record<string, unknown>
  if (f.version !== 1) return { ok: false, message: 'coverage.version must be 1.' }
  const list = (v: unknown, max: number, what: string): unknown[] | string => (v === undefined ? [] : Array.isArray(v) && v.length <= max ? v : `${what} must be a list of at most ${max}.`)

  let persona: CoverageUpload['persona'] = null
  if (f.persona != null) {
    const p = f.persona as Record<string, unknown>
    const label = text(p?.label, 80)
    if (!label) return { ok: false, message: 'coverage.persona needs a label.' }
    persona = { id: typeof p.id === 'string' && UUID_RE.test(p.id) ? p.id : null, label }
  }
  const b = f.budget as Record<string, unknown> | null | undefined
  const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000 ? v : null)
  const budget = b && int(b.maxStates) !== null && int(b.maxDepth) !== null && int(b.minutes) !== null ? { maxStates: b.maxStates as number, maxDepth: b.maxDepth as number, minutes: b.minutes as number } : null
  const stoppedBy = f.stoppedBy === 'states' || f.stoppedBy === 'time' ? f.stoppedBy : null

  const sources = (v: unknown, what: string): string[] | string => {
    const l = list(v, COVERAGE_UPLOAD_MAX_SOURCES, what)
    if (typeof l === 'string') return l
    return [...new Set(l.map(path).filter((x): x is string => !!x))]
  }
  const codeRoutes = sources(f.codeRoutes, 'coverage.codeRoutes')
  if (typeof codeRoutes === 'string') return { ok: false, message: codeRoutes }
  const sitemap = sources(f.sitemap, 'coverage.sitemap')
  if (typeof sitemap === 'string') return { ok: false, message: sitemap }

  const rawRoutes = list(f.routes, COVERAGE_UPLOAD_MAX_ROUTES, 'coverage.routes')
  if (typeof rawRoutes === 'string') return { ok: false, message: rawRoutes }
  const routes: UploadedRoute[] = []
  for (const [i, r] of rawRoutes.entries()) {
    const x = (r ?? {}) as Record<string, unknown>
    const p = path(x.path)
    if (!p || !(OUTCOMES as readonly unknown[]).includes(x.outcome) || !(ORIGINS as readonly unknown[]).includes(x.origin)) return { ok: false, message: `coverage.routes[${i}] is malformed.` }
    // A redirect off the app is kept as its origin (https://…), never followed.
    const final = x.finalPath == null ? null : path(x.finalPath) ?? (typeof x.finalPath === 'string' && /^https?:\/\/[^\s/]{1,200}$/.test(x.finalPath) ? x.finalPath : null)
    routes.push({ path: p, outcome: x.outcome as Outcome, origin: x.origin as UploadedRoute['origin'], linked: x.linked === true, finalPath: final, reason: text(x.reason, 200) || null })
  }

  const rawStates = list(f.states, COVERAGE_UPLOAD_MAX_STATES, 'coverage.states')
  if (typeof rawStates === 'string') return { ok: false, message: rawStates }
  const states: UploadedState[] = []
  for (const [i, s] of rawStates.entries()) {
    const x = (s ?? {}) as Record<string, unknown>
    const p = path(x.path)
    const label = text(x.label, 300)
    if (!p || !label || !(KINDS as readonly unknown[]).includes(x.kind) || !Array.isArray(x.steps)) return { ok: false, message: `coverage.states[${i}] is malformed.` }
    const steps = (x.steps as unknown[]).slice(0, 8).map((t) => text(t, 60)).filter((t): t is string => !!t)
    states.push({ path: p, surfaceKey: x.surfaceKey == null ? null : path(x.surfaceKey), label, kind: x.kind as UploadedState['kind'], steps })
  }
  return { ok: true, value: { persona, budget, stoppedBy, codeRoutes, sitemap, routes, states } }
}

// ── Route keys ──────────────────────────────────────────────────────────────

const ID_SEG_RE = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i

/** Pure: the path without the app's base path (`/glot-it/me` → `/me`). */
export function stripBase(p: string, basePath: string | null): string {
  const base = basePath && basePath !== '/' ? basePath.replace(/\/+$/, '') : ''
  if (!base) return p
  if (p === base) return '/'
  return p.startsWith(`${base}/`) || p.startsWith(`${base}?`) ? p.slice(base.length) || '/' : p
}

/**
 * Pure: a route key: the path without its query, hash and trailing slash,
 * ids collapsed to `:id`, and a code parameter in any router's spelling
 * (`[id]`, `[...rest]`, `:id`, `*`) written as `:name`.
 */
export function coverageRouteKey(p: string, basePath: string | null = null): string {
  const q = p.search(/[?#]/)
  const pathname = stripBase(q < 0 ? p : p.slice(0, q), basePath)
  const segs = pathname
    .split('/')
    .filter(Boolean)
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => {
      const dyn = /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(s)
      if (dyn) return `:${dyn[1]}`
      if (s === '*') return ':rest'
      if (ID_SEG_RE.test(s)) return ':id'
      return s
    })
  return `/${segs.join('/')}`
}

/** Pure: a key with parameters (`/learn/:slug`) matches the concrete keys it serves (`/learn/thai-tones`, `/learn/:id`). */
export function keyMatches(pattern: string, key: string): boolean {
  if (!pattern.includes('/:')) return pattern === key
  const p = pattern.split('/')
  const k = key.split('/')
  // A catch-all (`[...rest]` → :rest at the end) takes the rest.
  const rest = p[p.length - 1] === ':rest'
  if (rest ? k.length < p.length : k.length !== p.length) return false
  return p.every((seg, i) => (rest && i === p.length - 1) || seg.startsWith(':') || seg === k[i])
}

const hasParam = (key: string) => key.includes('/:')

// ── Reconciliation ──────────────────────────────────────────────────────────

export interface CoverageRow {
  route_key: string
  sources: CoverageSource[]
  status: CoverageStatus
  reason: string | null
  final_path: string | null
  /** The click paths that reached states on this route, first found first. */
  reached_via: Array<{ label: string; kind: string; steps: string[]; surfaceKey: string | null }>
  /** The route's own picture (its page), when one was taken. */
  surface_key: string | null
}

/** How sure an outcome is: the best one seen for a key wins. */
const OUTCOME_RANK: Record<Outcome, number> = { reached: 0, same_as_another: 1, redirected: 2, needs_sign_in: 3, forbidden: 4, not_found: 5, error: 6, not_tried: 7 }
const SIGN_IN_RE = /\/(log-?in|sign-?in|auth)\b/i

interface Seen {
  route: UploadedRoute
  /** The concrete keys a pattern row stands for. */
  count: number
}

/**
 * Pure: one row per route key. `visitorRoutes` are the routes real visitors
 * opened (session_page_views), `basePath` the app's address path.
 */
export function reconcileCoverage(up: CoverageUpload, opts: { visitorRoutes: readonly string[]; basePath: string | null }): CoverageRow[] {
  const base = opts.basePath
  const codeKnown = up.codeRoutes.length > 0
  const code = new Set(up.codeRoutes.map((r) => coverageRouteKey(r, null)))
  const patterns = [...code].filter(hasParam)
  const sitemap = new Set(up.sitemap.map((p) => coverageRouteKey(p, base)))
  const visitors = new Set(opts.visitorRoutes.map((p) => coverageRouteKey(p, base)))

  // Every concrete key folds into the code pattern that serves it, so a template is one row.
  const rowKey = (k: string): string => (code.has(k) ? k : patterns.find((p) => keyMatches(p, k)) ?? k)

  const sources = new Map<string, Set<CoverageSource>>()
  const add = (k: string, s: CoverageSource) => {
    const key = rowKey(k)
    const set = sources.get(key) ?? new Set<CoverageSource>()
    set.add(s)
    sources.set(key, set)
  }
  for (const k of code) add(k, 'code')
  for (const k of sitemap) add(k, 'sitemap')
  for (const k of visitors) add(k, 'visitor')
  // A concrete key that a pattern serves also counts as code.
  for (const k of [...sitemap, ...visitors]) if (patterns.some((p) => keyMatches(p, k))) add(k, 'code')

  const seen = new Map<string, Seen>()
  for (const r of up.routes) {
    const k = coverageRouteKey(r.path, base)
    const key = rowKey(k)
    add(k, 'explored')
    const prior = seen.get(key)
    if (!prior) seen.set(key, { route: r, count: 1 })
    else {
      prior.count++
      if (OUTCOME_RANK[r.outcome] < OUTCOME_RANK[prior.route.outcome]) prior.route = { ...r, linked: r.linked || prior.route.linked }
      else if (r.linked) prior.route = { ...prior.route, linked: true }
    }
  }

  const states = new Map<string, CoverageRow['reached_via']>()
  for (const s of up.states) {
    const key = rowKey(coverageRouteKey(s.path, base))
    const list = states.get(key) ?? []
    if (list.length < COVERAGE_STATES_PER_ROW) list.push({ label: s.label, kind: s.kind, steps: s.steps, surfaceKey: s.surfaceKey })
    states.set(key, list)
  }

  const rows: CoverageRow[] = []
  for (const [key, set] of sources) {
    const obs = seen.get(key)
    const via = states.get(key) ?? []
    const surface = via.find((v) => v.kind === 'page' && v.surfaceKey)?.surfaceKey ?? null
    const srcs = (['code', 'sitemap', 'visitor', 'explored'] as const).filter((s) => set.has(s))
    const like = obs && obs.count > 1 ? `${obs.count} pages like this.` : null
    let status: CoverageStatus
    let reason: string | null = null
    let final: string | null = obs?.route.finalPath ?? null
    if (!obs) {
      // A code route with a parameter has no page to open until a real visit fills one in.
      status = hasParam(key) && !set.has('visitor') && !set.has('sitemap') ? 'needs_example' : 'not_tried'
      reason = status === 'needs_example' ? 'No real visit gave this route a value to open it with.' : up.stoppedBy ? `The ${up.stoppedBy === 'time' ? 'time' : 'state'} budget ran out first.` : 'Nothing in the app led here.'
    } else {
      const o = obs.route
      switch (o.outcome) {
        case 'reached':
        case 'same_as_another':
          if (codeKnown && !set.has('code')) {
            // Reached, but the code declares no such route: a CMS or SEO page when the sitemap lists it.
            if (set.has('sitemap')) {
              status = 'not_in_code'
              reason = 'A public page: the sitemap lists it, the code has no route for it.'
            } else {
              status = 'orphan'
              reason = 'Reached, but neither the code nor the sitemap has this route.'
            }
          } else {
            status = 'reached'
            reason = o.linked || o.origin === 'link' || o.origin === 'trigger' || o.origin === 'start' ? like : ['Only opened directly: no link or button in the app leads here.', like].filter(Boolean).join(' ')
          }
          break
        case 'redirected':
          status = final && SIGN_IN_RE.test(final) ? 'needs_sign_in' : 'redirected'
          reason = status === 'needs_sign_in' ? 'It sends this account to the sign-in page.' : final ? `It opens ${final} instead.` : 'It opens another page instead.'
          break
        case 'needs_sign_in':
          status = 'needs_sign_in'
          reason = o.reason ?? 'It needs a sign-in.'
          break
        case 'forbidden':
          status = 'needs_role'
          reason = 'This account may not see it: it needs another role or plan.'
          break
        case 'not_found':
          status = 'not_found'
          reason = o.reason ?? "It shows the app's not-found page."
          break
        case 'error':
          status = 'error'
          reason = o.reason ?? 'It did not load.'
          break
        default:
          status = 'not_tried'
          reason = up.stoppedBy ? `The ${up.stoppedBy === 'time' ? 'time' : 'state'} budget ran out first.` : 'The explorer stopped before it.'
      }
    }
    if (status !== 'redirected' && status !== 'needs_sign_in') final = null
    rows.push({ route_key: key.slice(0, 300), sources: [...srcs], status, reason: reason ? reason.slice(0, 300) : null, final_path: final ? final.slice(0, 300) : null, reached_via: via, surface_key: surface })
  }
  return rows.sort((a, b) => (a.route_key < b.route_key ? -1 : a.route_key > b.route_key ? 1 : 0)).slice(0, COVERAGE_MAX_ROWS)
}

// ── Summary ─────────────────────────────────────────────────────────────────

/** A page only the sitemap knows of is a public page, never part of "your app". */
export function isPublicOnly(row: Pick<CoverageRow, 'sources'>): boolean {
  return !row.sources.includes('code') && !row.sources.includes('visitor') && row.sources.includes('sitemap')
}

export interface CoverageSummary {
  /** Rows that are part of the app (code, real visits, or found inside it), and how many were reached. */
  appRoutes: number
  reached: number
  publicPages: number
  counts: Record<CoverageStatus, number>
  /** "41 of 58 app routes reached as Alice · 6 need a role · 3 not found · 2 orphans · 12 public pages". */
  line: string
}

const PLURAL: Partial<Record<CoverageStatus, [string, string]>> = {
  needs_sign_in: ['needs a sign-in', 'need a sign-in'],
  needs_role: ['needs a role', 'need a role'],
  needs_example: ['needs an example value', 'need an example value'],
  redirected: ['redirects', 'redirect'],
  not_found: ['not found', 'not found'],
  error: ['did not load', 'did not load'],
  orphan: ['orphan', 'orphans'],
  not_tried: ['not tried', 'not tried'],
}

/** Pure: the counts and the one line the console shows. */
export function coverageSummary(rows: readonly CoverageRow[], persona: string | null): CoverageSummary {
  const counts = Object.fromEntries(COVERAGE_STATUSES.map((s) => [s, 0])) as Record<CoverageStatus, number>
  let appRoutes = 0
  let reached = 0
  let publicPages = 0
  for (const r of rows) {
    if (isPublicOnly(r) || r.status === 'not_in_code') {
      publicPages++
      continue
    }
    appRoutes++
    counts[r.status]++
    if (r.status === 'reached' || r.status === 'orphan') reached++
  }
  const parts = [`${reached} of ${appRoutes} app route${appRoutes === 1 ? '' : 's'} reached${persona ? ` as ${persona}` : ''}`]
  for (const s of ['needs_sign_in', 'needs_role', 'needs_example', 'redirected', 'not_found', 'error', 'orphan', 'not_tried'] as const) {
    const n = counts[s]
    if (n) parts.push(`${n} ${PLURAL[s]![n === 1 ? 0 : 1]}`)
  }
  if (publicPages) parts.push(`${publicPages} public page${publicPages === 1 ? '' : 's'}`)
  return { appRoutes, reached, publicPages, counts, line: parts.join(' · ') }
}

/**
 * Whether a coverage run signed in: ux_runs.has_account as recorded, null when it was not (older
 * runs, local uploads). The map read null as signed out (review r8 follow-up).
 */
export function coverageRunSignedIn(hasAccount: unknown): boolean | null {
  return typeof hasAccount === 'boolean' ? hasAccount : null
}
