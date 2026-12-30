// SPDX-License-Identifier: MIT
/**
 * Turns a running app into a list of surfaces: every same-origin page
 * reachable from the start paths, plus the tabs, dialogs and menus each page
 * opens. Runs inside a guarded session, so nothing it clicks can write.
 *
 * Pages whose DOM structure matches one already seen (`/reports/1` and
 * `/reports/2`) are kept once.
 */

import { createHash, randomBytes } from 'node:crypto'
import type { Page } from 'playwright'
import { gotoPatiently, replay, settle, surfaceUrl, type BrowserSession } from './capture.js'
import { isDestructiveLabel } from './guard.js'
import {
  appRelative,
  EXPLORE_ROUTES_SHARE,
  exploreRoutesThenPanels,
  httpOutcome,
  looksForbidden,
  matchesNotFound,
  notFoundProbePath,
  pageFingerprint,
  stateKey,
  type CoverageRoute,
  type ExploreDriver,
  type ExploreKind,
  type PageFingerprint,
  type RouteOrigin,
  type RouteOutcome,
  type TriggerCandidate,
  underBase,
} from './explore-plan.js'
import { isWorthVisiting, routesFromSource, sitemapPaths, trimTrailingSlashes } from './routes.js'
import type { ReplayStep, Surface, SurfaceKind } from './types.js'

/**
 * What discovery saw of each path it tried, for Screens' coverage (ADR 0137).
 * Pass one in `record`; discovery fills it as it goes.
 */
export interface DiscoverRecord {
  routes: Map<string, CoverageRoute>
  /** Paths some link or click in the app led to (even when already queued or visited). */
  linked: Set<string>
  /** The sitemap's paths, as read. */
  sitemap: string[]
  stoppedBy: 'states' | 'time' | null
  notFound: PageFingerprint | null
}

export function newDiscoverRecord(): DiscoverRecord {
  return { routes: new Map(), linked: new Set(), sitemap: [], stoppedBy: null, notFound: null }
}

export interface DiscoverOptions {
  baseUrl: string
  startPaths?: string[]
  /** Repo (or app) directory to read routes from; see routes.ts. */
  sourceDir?: string
  maxPages?: number
  maxStatesPerPage?: number
  /** Paths never visited (globs on pathname), on top of sign-out routes. */
  excludePaths?: string[]
  /**
   * Only pathnames equal to or under this prefix are visited, e.g.
   * `/mushi-mushi/admin` for a console that shares its origin with docs and
   * a landing site. Omit for the whole origin.
   */
  scopePath?: string
  /**
   * When two pages count as the same: 'shape' (default) by DOM structure, so
   * `/reports/1` and `/reports/2` are worked on once; 'route' by pathname with
   * ids collapsed and the query ignored, for an app shell whose sidebar and
   * header make every page hash alike (the console kept 3 of 75 loads by
   * shape, 2026-10-24).
   */
  dedupe?: 'shape' | 'route' | 'route+main'
  /**
   * Visit only startPaths (and the tabs, dialogs and menus they open): no
   * routes from the source or sitemap, no following links. Set when the
   * person named the pages.
   */
  onlyStartPaths?: boolean
  // ── Screens explore (ADR 0137). Every field below is optional; leaving them
  // all out keeps discovery exactly as audit, the loop and the scorecard use it.
  /** Clicks from a page to its deepest state. 1 (default): tabs, dialogs and menus one level deep. */
  maxDepth?: number
  /**
   * 'basic' (default): tabs, dialog and menu openers, closed buttons.
   * 'extended': also accordions (`details > summary`), `aria-controls`, menu
   * items inside an open menu, `role=button` and plain buttons whose name
   * passes the explorer's verb filter (guard.ts exploreClickVerdict).
   */
  triggers?: 'basic' | 'extended'
  /** Load one made-up path first and treat pages that look like it as the app's not-found page. */
  notFound?: boolean
  /**
   * States (pages included) the run keeps at most, and the epoch ms past which
   * nothing new starts. Explore loads every route first, then opens panels:
   * `routesDeadline` is when the route pass stops loading (default: 55% of the
   * way to `deadline`); what it leaves goes to panels.
   */
  budget?: { maxStates?: number; deadline?: number; routesDeadline?: number }
  /**
   * Explore: code routes with a parameter (`/reports/[id]`, `/team/:id`), under
   * the base path. Each is opened once with a value from a link the app itself
   * showed (`/reports/3fa8…`); with no such link it stays unopened.
   */
  routePatterns?: readonly string[]
  /** Browser size while mapping (default 1440x900). */
  viewport?: { width: number; height: number }
  /** CSS selectors never clicked (the project's "don't click" list). */
  dontClick?: readonly string[]
  /** More start paths, each with where it came from (the code map, real visitors). */
  seeds?: ReadonlyArray<{ path: string; origin: RouteOrigin }>
  /** Filled in as discovery goes (coverage.json). */
  record?: DiscoverRecord
  now?: () => number
  onProgress?: (msg: string) => void
  /** Stops discovery between pages (the studio's Stop button). */
  signal?: AbortSignal
}

/** Redirects to one sign-in path before discovery treats it as an auth wall. */
const AUTH_WALL_REDIRECTS = 5
/** Redirects to one path that are followed; past it the target is a moving one. */
const MAX_REDIRECT_FOLLOWS = 3
/** Page loads one mapping may make, per page it may keep: a hard stop for any loop. */
const LOADS_PER_PAGE = 5
const SIGN_IN_PATH_RE = /\/(log-?in|sign-?in|auth)\b/i
const SIGN_OUT_PATH_RE =/\/(log-?out|sign-?out|logoff)\b/i

/** @internal Exported for tests only. Pure: `pathname` is `scope` or under it (`/a/admin` covers `/a/admin/x`, not `/a/administer`). */
export function inScope(pathname: string, scope: string | undefined): boolean {
  if (!scope) return true
  const s = trimTrailingSlashes(scope) || '/'
  if (s === '/') return true
  return pathname === s || pathname.startsWith(`${s}/`)
}

/** @internal Exported for tests only. Pure: a route key: the pathname with ids (numbers, uuids, long hex) collapsed, the query dropped. */
export function routeKey(path: string): string {
  const q = path.search(/[?#]/)
  const pathname = q < 0 ? path : path.slice(0, q)
  const collapsed = pathname
    .split('/')
    .map((seg) => (/^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i.test(seg) ? ':id' : seg))
    .join('/')
  return trimTrailingSlashes(collapsed) || '/'
}

/** Pure: same-origin, normalized path (no hash), or null to skip. */
export function normalizeLink(href: string, baseUrl: string): string | null {
  let u: URL
  try {
    u = new URL(href, baseUrl)
  } catch {
    return null
  }
  const base = new URL(baseUrl)
  if (u.origin !== base.origin) return null
  if (!/^https?:$/.test(u.protocol)) return null
  if (SIGN_OUT_PATH_RE.test(u.pathname)) return null
  if (/\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|csv|json|xml|txt|js|css|map)$/i.test(u.pathname)) return null
  return u.pathname + u.search
}

export function surfaceKey(path: string, steps: readonly ReplayStep[]): string {
  const raw = [path, ...steps.map((s) => s.label)].join(' > ')
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'root'
  return `${slug}-${createHash('sha1').update(raw).digest('hex').slice(0, 6)}`
}

function globMatch(glob: string, path: string): boolean {
  const re = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
  return re.test(path)
}

/**
 * Structural fingerprint of the visible DOM: tags and roles to depth 8, with
 * runs of identical sibling shapes collapsed so a 3-row and a 30-row table
 * hash the same.
 */
async function domHash(page: Page): Promise<string> {
  const shape = await page.evaluate(() => {
    function sig(el: Element, depth: number): string {
      const role = el.getAttribute('role')
      const head = el.tagName.toLowerCase() + (role ? `[${role}]` : '')
      if (depth >= 8 || el.tagName === 'svg') return head
      const kids: string[] = []
      for (const child of Array.from(el.children)) {
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(child.tagName)) continue
        // Hidden panels and closed dialogs are not part of what the user sees.
        if ((child as HTMLElement).hidden || getComputedStyle(child).display === 'none') continue
        const s = sig(child, depth + 1)
        if (kids[kids.length - 1] !== s) kids.push(s)
      }
      return kids.length ? `${head}(${kids.join(',')})` : head
    }
    return sig(document.body, 0)
  })
  return createHash('sha1').update(shape).digest('hex').slice(0, 16)
}

interface Trigger {
  selector: string
  label: string
  role: string
}

/** A quoted attribute value: backslashes escaped before quotes, or a trailing `\` would eat the closing quote. */
function quoteAttr(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Pure, for tests: the selector replay uses for a trigger, by test id first, else by role and name. * @internal Exported for tests only.
 */
export function triggerSelector(testId: string | null, role: string, label: string): string {
  if (testId) return `[data-testid=${quoteAttr(testId)}]`
  return role ? `role=${role}[name=${quoteAttr(label)}]` : ''
}

/** Elements that open a state without navigating: tabs, dialog and menu triggers. */
async function findTriggers(page: Page): Promise<Trigger[]> {
  const raw = await page.evaluate(() => {
    const found: Array<{ testId: string | null; label: string; role: string }> = []
    const candidates = document.querySelectorAll(
      '[role="tab"]:not([aria-selected="true"]), [aria-haspopup="dialog"], [aria-haspopup="menu"], [aria-haspopup="true"], button[aria-expanded="false"]',
    )
    for (const el of Array.from(candidates)) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      const label = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60)
      if (!label) continue
      const role = el.getAttribute('role') || (el.tagName === 'BUTTON' ? 'button' : el.tagName === 'A' ? 'link' : '')
      found.push({ testId: el.getAttribute('data-testid'), label, role })
    }
    return found
  })
  const triggers: Trigger[] = []
  const seen = new Set<string>()
  for (const { testId, label, role } of raw) {
    const selector = triggerSelector(testId, role, label)
    if (!selector || seen.has(selector)) continue
    seen.add(selector)
    triggers.push({ selector, label, role })
  }
  return triggers
}

async function openedKind(page: Page, trigger: Trigger): Promise<SurfaceKind | null> {
  return page.evaluate((role) => {
    const visible = (sel: string) =>
      Array.from(document.querySelectorAll(sel)).some((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
    if (visible('[role="dialog"], [role="alertdialog"], dialog[open]')) return 'dialog'
    if (visible('[role="menu"], [role="listbox"]')) return 'menu'
    if (role === 'tab') return 'tab'
    return null
  }, trigger.role) as Promise<SurfaceKind | null>
}

// ── Screens explore (ADR 0137): the page side of explore-plan.ts ────────────

const OVERLAY_SEL = '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]'

/**
 * In-page: each visible overlay's signature (role and name), in document
 * order, and the index of the last one that was not already on the page when
 * it loaded (`root`): a cookie banner or chat widget that is always there
 * never counts as what a click opened, and never traps the walk inside it.
 */
const OVERLAYS_FN = `(sel, root) => {
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
  const all = Array.from(document.querySelectorAll(sel))
  const sigs = []
  let opened = -1
  all.forEach((el, i) => {
    if (!visible(el)) return
    const sig = (el.getAttribute('role') || el.tagName.toLowerCase()) + '|' + (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 40)
    sigs.push(sig)
    if (root && !root.includes(sig)) opened = i
  })
  return { sigs, opened }
}`

/** The visible overlays and the one a click opened. Evaluated as a string (the browser's devtools channel, not the page's eval), so an app's CSP never blocks it. */
async function overlaysOnScreen(page: Page, rootOverlays: readonly string[] | null): Promise<{ sigs: string[]; opened: number }> {
  return (await page.evaluate(`(${OVERLAYS_FN})(${JSON.stringify(OVERLAY_SEL)}, ${JSON.stringify(rootOverlays ? [...rootOverlays] : null)})`).catch(() => ({ sigs: [], opened: -1 }))) as { sigs: string[]; opened: number }
}

/**
 * Every control that may open a state, inside the open overlay when there is
 * one (clicking behind a modal does nothing). Never one inside a `dontClick`
 * selector, and none at all while a password field shows (a re-sign-in or
 * change-password form is not explored).
 */
async function findExploreTriggers(page: Page, dontClick: readonly string[], rootOverlays: readonly string[] = []): Promise<TriggerCandidate[]> {
  const { opened } = await overlaysOnScreen(page, rootOverlays)
  const raw = await page.evaluate(
    ({ overlaySel, skip, opened }) => {
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect()
        const s = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      }
      if (Array.from(document.querySelectorAll('input[type="password"]')).some(visible)) return []
      // Inside the overlay the last click opened, never one that was there when the page loaded.
      const overlay = opened >= 0 ? document.querySelectorAll(overlaySel)[opened] : null
      const root: ParentNode = overlay ?? document
      // Outside the main region (header, sidebar) is the app shell every page shows; an app with no main region has no shell to tell apart.
      const main = overlay ? null : document.querySelector('main, [role="main"]')
      const scopeOf = (el: Element): 'main' | 'shell' => (main && !main.contains(el) ? 'shell' : 'main')
      const skipped = (el: Element) =>
        skip.some((sel) => {
          try {
            return !!el.closest(sel)
          } catch {
            return false
          }
        })
      const aria =
        '[role="tab"]:not([aria-selected="true"]), [aria-haspopup="dialog"], [aria-haspopup="menu"], [aria-haspopup="true"], [aria-haspopup="listbox"], [aria-expanded="false"], [aria-controls], [role="menuitem"], details:not([open]) > summary, [role="button"]'
      const found: Array<{ testId: string | null; label: string; role: string; summary: boolean; hint: 'aria' | 'none'; scope: 'main' | 'shell' }> = []
      const take = (el: Element, hint: 'aria' | 'none') => {
        if (!visible(el) || skipped(el)) return
        if (el.tagName === 'BUTTON' && ((el as HTMLButtonElement).type === 'submit' && (el as HTMLButtonElement).form)) return
        if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return
        const label = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60)
        if (!label) return
        const summary = el.tagName === 'SUMMARY'
        const role = el.getAttribute('role') || (el.tagName === 'BUTTON' ? 'button' : el.tagName === 'A' ? 'link' : '')
        found.push({ testId: el.getAttribute('data-testid'), label, role, summary, hint, scope: scopeOf(el) })
      }
      for (const el of Array.from(root.querySelectorAll(aria))) take(el, 'aria')
      // Plain buttons last: no ARIA says they open anything, so only their name decides (rankTriggers).
      for (const el of Array.from(root.querySelectorAll('button:not([aria-haspopup]):not([aria-expanded]):not([aria-controls])'))) take(el, 'none')
      return found
    },
    { overlaySel: OVERLAY_SEL, skip: [...dontClick], opened },
  )
  const out: TriggerCandidate[] = []
  for (const r of raw) {
    // A link-role control navigates: the crawler follows links already.
    if (r.role === 'link') continue
    const selector = r.summary ? (r.testId ? `[data-testid=${quoteAttr(r.testId)}]` : `details > summary:has-text(${quoteAttr(r.label)})`) : triggerSelector(r.testId, r.role, r.label)
    if (selector) out.push({ selector, label: r.label, role: r.role, hint: r.hint, scope: r.scope })
  }
  return out
}

interface PageState {
  mainAria: string
  overlay: { role: string | null; aria: string | null }
  /** Every visible overlay's signature: on the page's own load, its background ones. */
  overlaySigs: string[]
  title: string
  heading: string
  mainText: string
}

/**
 * What is on screen now: the main region's aria snapshot, the overlay a click
 * opened (one not among `rootOverlays`, the page's own; null = read the page
 * as it loaded, no overlay counted), the title and first heading.
 */
async function readPageState(page: Page, rootOverlays: readonly string[] | null = null): Promise<PageState> {
  const main = page.locator('main, [role="main"]').first()
  const hasMain = (await main.count().catch(() => 0)) > 0
  const mainAria = await (hasMain ? main : page.locator('body')).ariaSnapshot({ timeout: 3000 }).catch(() => '')
  const found = await overlaysOnScreen(page, rootOverlays)
  const over = found.opened >= 0 ? page.locator(OVERLAY_SEL).nth(found.opened) : null
  const overRole = over ? await over.evaluate((el) => el.getAttribute('role') || 'dialog').catch(() => null) : null
  const overAria = over && overRole ? await over.ariaSnapshot({ timeout: 3000 }).catch(() => '') : null
  const facts = await page
    .evaluate(() => {
      const root = document.querySelector('main, [role="main"]') || document.body
      const h = root.querySelector('h1, h2')
      return { title: document.title, heading: (h as HTMLElement | null)?.innerText ?? '', mainText: ((root as HTMLElement).innerText ?? '').slice(0, 4000) }
    })
    .catch(() => ({ title: '', heading: '', mainText: '' }))
  return { mainAria, overlay: { role: overRole, aria: overAria }, overlaySigs: found.sigs, ...facts }
}

/** What the last click opened, from what is on screen and the control's role. */
function exploreKind(state: PageState, role: string | undefined): ExploreKind {
  if (state.overlay.role === 'menu' || state.overlay.role === 'listbox') return 'menu'
  if (state.overlay.role) return 'dialog'
  if (role === 'tab') return 'tab'
  return 'section'
}

/** The explorer's driver on one page: load fresh, replay the clicks, read the state. */
function pageDriver(page: Page, baseUrl: string, dontClick: readonly string[]): ExploreDriver & { roles: Map<string, string>; roots: Map<string, string[]> } {
  const roles = new Map<string, string>()
  // Each page's own overlays as it loaded (discover sets them): a banner there is background, never a state.
  const roots = new Map<string, string[]>()
  return {
    roles,
    roots,
    async visit(path, steps) {
      await gotoPatiently(page, surfaceUrl(baseUrl, path))
      await settle(page)
      await replay(page, steps)
      const landed = new URL(page.url())
      const root = roots.get(path) ?? []
      const state = await readPageState(page, root)
      const triggers = await findExploreTriggers(page, dontClick, root).catch(() => [] as TriggerCandidate[])
      for (const t of triggers) roles.set(t.selector, t.role)
      const last = steps[steps.length - 1]
      return {
        key: stateKey(landed.pathname + landed.search, state.mainAria, state.overlay),
        landed: landed.pathname + landed.search,
        kind: last ? exploreKind(state, roles.get(last.selector)) : 'page',
        triggers,
      }
    },
  }
}

/**
 * Pure: a screen's name. The page title, unless another screen already has
 * that title (an SPA often keeps one <title>), then a name from the path:
 * "/" → "Home", "/account/settings/" → "Account / Settings".
 * @internal Exported for tests only.
 */
export function pageLabel(title: string, path: string, others: ReadonlyArray<{ label: string }>): string {
  const t = title.trim()
  if (t && !others.some((o) => o.label === t)) return t
  const parts = new URL(path, 'http://x').pathname.split('/').filter(Boolean)
  const fromPath = parts.length
    ? parts.map((p) => decodeURIComponent(p).replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())).join(' / ')
    : 'Home'
  return others.some((o) => o.label === fromPath) ? `${fromPath} (${path})` : fromPath
}

/** The two moves a page load makes on the queue: a redirect's target goes first; behind a sign-in wall only it stays (how many were dropped). */
interface PathQueue {
  first(path: string): void
  keepOnly(keep: (path: string) => boolean): number
}

/** A page as it loaded: where it landed, its name, its shape, and its links as written. */
interface LoadedPage {
  here: string
  title: string
  shape: string
  links: Array<{ href: string; label: string }>
}

export async function discover(session: BrowserSession, opts: DiscoverOptions): Promise<Surface[]> {
  const now = opts.now ?? Date.now
  // Explore mode (ADR 0137): deeper than one click, or the extended set of controls.
  const exploring = (opts.maxDepth ?? 1) > 1 || opts.triggers === 'extended'
  const stateBudget = opts.budget?.maxStates ?? Number.POSITIVE_INFINITY
  const deadline = opts.budget?.deadline ?? Number.POSITIVE_INFINITY
  const maxPages = Math.min(opts.maxPages ?? 40, stateBudget)
  const maxStates = opts.maxStatesPerPage ?? 8
  const exclude = opts.excludePaths ?? []
  const progress = opts.onProgress ?? (() => {})
  const only = Boolean(opts.onlyStartPaths && opts.startPaths?.length)
  const record = opts.record
  const origin = new Map<string, RouteOrigin>()
  const seedAs = (paths: readonly string[], from: RouteOrigin) => {
    for (const p of paths) if (!origin.has(p)) origin.set(p, from)
    return paths
  }
  const scopeBase = trimTrailingSlashes(opts.scopePath ?? '')
  const sitemap = only ? [] : await sitemapPaths(opts.baseUrl)
  if (record) record.sitemap = sitemap
  const seeded = [
    ...seedAs(opts.startPaths?.length ? opts.startPaths : ['/'], 'start'),
    // Code names routes app-relative (`/me`); the app may be served under scopePath (`/glot-it`).
    // Match the hints without it, and visit the code routes under it.
    ...(only ? [] : seedAs((opts.sourceDir ? routesFromSource(opts.sourceDir, { knownPaths: [...(opts.startPaths ?? ['/']), ...sitemap].map((p) => appRelative(scopeBase, p)) }) : []).filter(isWorthVisiting).map((p) => underBase(scopeBase, p)), 'code')),
    ...(only ? [] : seedAs(sitemap.filter(isWorthVisiting), 'sitemap')),
    ...(only ? [] : (opts.seeds ?? []).filter((s) => isWorthVisiting(s.path)).map((s) => seedAs([s.path], s.origin)[0]!)),
  ]
  // Out-of-scope paths never enter the queue: they would spend page loads (a site sitemap lists docs and landing pages).
  const scoped = (p: string) => inScope(new URL(p, opts.baseUrl).pathname, opts.scopePath)
  const queue = [...new Set(seeded)].filter(scoped)
  progress(only ? `${queue.length} page(s) you named` : `${queue.length} start path(s) from the source, sitemap and options`)
  const visited = new Set<string>()
  /** Where reached pages landed, and their names (explore keeps pages as surfaces only after its route pass). */
  const reachedPaths = new Set<string>()
  const reachedLabels: Array<{ label: string }> = []
  const seenShapes = new Set<string>()
  // Many start paths landing on the same sign-in page = an auth wall.
  const redirectsTo = new Map<string, number>()
  const surfaces: Surface[] = []
  let loads = 0
  /** Coverage: how one path ended (the first word about a path wins, except a later "reached"). */
  const note = (path: string, outcome: RouteOutcome, extra: { finalPath?: string; reason?: string } = {}) => {
    if (!record) return
    const prior = record.routes.get(path)
    if (prior && prior.outcome !== 'not_tried' && outcome !== 'reached') return
    record.routes.set(path, { path, outcome, origin: origin.get(path) ?? 'link', linked: prior?.linked ?? false, ...extra })
  }
  const enqueue = (next: string, from: RouteOrigin) => {
    record?.linked.add(next)
    if (!origin.has(next)) origin.set(next, from)
    if (!only && scoped(next) && !visited.has(next) && !queue.includes(next)) queue.push(next)
  }
  const page = await session.context.newPage()
  await page.setViewportSize(opts.viewport ?? { width: 1440, height: 900 })
  const driver = exploring ? pageDriver(page, opts.baseUrl, opts.dontClick ?? []) : null
  const clicked = new Set<string>()
  const stateKeys = new Set<string>()

  try {
    // One made-up path per run: what this app shows for a page it does not have.
    if (opts.notFound && record) {
      const probe = notFoundProbePath(opts.scopePath ?? '', randomBytes(6))
      const res = await gotoPatiently(page, surfaceUrl(opts.baseUrl, probe)).catch(() => undefined)
      if (res !== undefined) {
        await settle(page)
        const landed = new URL(page.url())
        // Only a page shown at the made-up address (or a 404) is the not-found page; a redirect home or to sign-in is not.
        if (landed.pathname === new URL(probe, opts.baseUrl).pathname || (res && res.status() === 404)) {
          const s = await readPageState(page).catch(() => null)
          if (s) record.notFound = pageFingerprint({ finalPath: landed.pathname, title: s.title, heading: s.heading, text: s.mainText, mainAria: s.mainAria })
        }
      }
    }
    /**
     * Loads one path and reads it, the same for both walks: a redirect (its
     * target followed a few times; many to one sign-in path is an auth wall),
     * the app's not-found page, a page that says "no access", a page already
     * seen. Null when the path was skipped (coverage says why); else the page
     * as it loaded, still on screen. `quick` settles briefly (explore's route
     * pass only reads the page; its picture is taken later).
     */
    const loadPage = async (path: string, q: PathQueue, quick: boolean): Promise<LoadedPage | null> => {
      if (visited.has(path)) {
        if (only) progress(`skipped ${path}: already visited`)
        return null
      }
      visited.add(path)
      if (exclude.some((g) => globMatch(g, new URL(path, opts.baseUrl).pathname))) return null

      const failed = (err: Error) => {
        progress(`skipped ${path}: it did not load (${err.message.split('\n')[0].slice(0, 120)})`)
        note(path, 'error', { reason: `It did not load: ${err.message.split('\n')[0].slice(0, 120)}` })
        return undefined
      }
      const res = await gotoPatiently(page, surfaceUrl(opts.baseUrl, path)).catch(failed)
      if (res === undefined) return null
      // null = no response after a retry (the page reloaded itself twice): go
      // on with what is on screen rather than drop the page without a word.
      if (res && res.status() >= 400) {
        progress(`skipped ${path}: HTTP ${res.status()}`)
        note(path, httpOutcome(res.status()) ?? 'error', { reason: `HTTP ${res.status()}` })
        return null
      }
      // The route pass reads the page, it takes no picture: a short settle (network idle at most 1.5 s, spinners 6 s).
      await (quick ? settle(page, 300, 1500, 6000) : settle(page))
      const landed = new URL(page.url())
      if (landed.origin !== new URL(opts.baseUrl).origin) {
        progress(`skipped ${path}: it leaves the app for ${landed.origin}`)
        note(path, 'redirected', { finalPath: landed.origin, reason: 'It leaves the app.' })
        return null
      }
      const landedPath = landed.pathname + landed.search
      // `/practice` → `/practice/` is the same page; loading it again only cost
      // time and, on glot.it, lost /practice and /chat (2026-10-06).
      const sameModuloSlash = (a: string, b: string) => a.replace(/\/(?=\?|$)/, '') === b.replace(/\/(?=\?|$)/, '')
      if (landedPath !== path && sameModuloSlash(landedPath, path)) {
        visited.add(landedPath)
        if (visited.has(landedPath) && reachedPaths.has(landedPath)) return null
      } else if (landedPath !== path && only) {
        progress(`skipped ${path}: it opens ${landedPath} instead`)
      }
      if (landedPath !== path && !sameModuloSlash(landedPath, path)) {
        // Redirected (sign-in wall, trailing slash): record the target instead.
        const n = (redirectsTo.get(landed.pathname) ?? 0) + 1
        redirectsTo.set(landed.pathname, n)
        note(path, SIGN_IN_PATH_RE.test(landed.pathname) ? 'needs_sign_in' : 'redirected', { finalPath: landedPath })
        if (!origin.has(landedPath)) origin.set(landedPath, 'redirect')
        // A target that keeps changing (a timestamp in the query) would be
        // followed forever: follow redirects to one path a few times only.
        if (!visited.has(landedPath) && n <= MAX_REDIRECT_FOLLOWS) q.first(landedPath)
        if (n === AUTH_WALL_REDIRECTS && SIGN_IN_PATH_RE.test(landed.pathname)) {
          // Seeded routes behind the wall would each cost a load and redirect; drop them.
          const skipped = q.keepOnly((p) => p === landedPath)
          progress(
            `${n} paths redirect to ${landed.pathname}: the app needs a signed-in session. ` +
              `Skipping the other ${skipped} queued path(s). Run \`mushi-ux login --url ${opts.baseUrl}\` and pass --login-url.`,
          )
        }
        return null
      }

      const here = landedPath
      // A page that redirects on the client after it loaded (glot.it's
      // /profile → /account when signed out) destroys the page under a read:
      // that skips this page, never the run (it lost 11 minutes of mapping
      // and six found pages, 2026-10-07).
      let shape: string
      let title: string
      let links: Array<{ href: string; label: string }>
      let mainKey: string | null = null
      try {
        shape = await domHash(page)
        if (record || driver || opts.dedupe === 'route+main') {
          // The page as it loaded: its own overlays (a cookie banner) are background for every state of it.
          const s = await readPageState(page)
          driver?.roots.set(here, s.overlaySigs)
          mainKey = stateKey(here, s.mainAria)
          if (record) {
            if (matchesNotFound(record.notFound, pageFingerprint({ finalPath: landed.pathname, title: s.title, heading: s.heading, text: s.mainText, mainAria: s.mainAria }))) {
              note(path, 'not_found', { reason: "It shows the app's not-found page." })
              progress(`skipped ${path}: it shows the app's not-found page`)
              return null
            }
            if (looksForbidden(s.mainText)) {
              note(path, 'forbidden', { reason: 'It says this account may not see it.' })
              progress(`skipped ${path}: it says this account may not see it`)
              return null
            }
          }
        }
        // A page the person named is always worked on: in an app shell several
        // routes share one structure while loading, and glot.it lost /words,
        // /chat and /account to this check (2026-10-06).
        const dedupeKey = opts.dedupe === 'route' ? `route:${routeKey(here)}` : opts.dedupe === 'route+main' ? `main:${mainKey}` : shape
        if (seenShapes.has(dedupeKey) && !only) {
          note(path, 'same_as_another', here !== path ? { finalPath: here } : {})
          return null
        }
        title = pageLabel(await page.title(), here, driver ? reachedLabels : surfaces)
        links = await page.$$eval('a[href]', (as) =>
          as.map((a) => ({ href: a.getAttribute('href') ?? '', label: (a as HTMLElement).innerText.trim() })),
        )
        seenShapes.add(dedupeKey)
      } catch (err) {
        if (opts.signal?.aborted) throw err
        progress(`skipped ${path}: it changed while being read (${(err as Error).message.split('\n')[0].slice(0, 120)})`)
        note(path, 'error', { reason: 'It changed while being read.' })
        return null
      }
      if (mainKey) stateKeys.add(mainKey)
      reachedPaths.add(here)
      note(path, 'reached', here !== path ? { finalPath: here } : {})
      if (here !== path) note(here, 'reached')
      progress(`page ${here}`)
      return { here, title, shape, links }
    }

    if (driver) {
      // Explore (ADR 0137, amended 2026-12-09): every known route once, no
      // clicks; then the tabs, dialogs, menus and sections of the reached
      // pages, spread across them (explore-plan.ts exploreRoutesThenPanels).
      const started = now()
      const routesDeadline = opts.budget?.routesDeadline ?? (Number.isFinite(deadline) ? started + (deadline - started) * EXPLORE_ROUTES_SHARE : deadline)
      const shapes = new Map<string, string>()
      const seeds = queue.splice(0)
      const explored = await exploreRoutesThenPanels(
        {
          visit: driver.visit,
          load: async (path, q) => {
            const got = await loadPage(path, { first: (p) => void q.add(p, 'next'), keepOnly: (keep) => q.keepOnly(keep) }, true)
            if (!got) return null
            shapes.set(got.here, got.shape)
            reachedLabels.push({ label: got.title })
            // The page's controls as it loaded, read now so the panel phase needs no extra load.
            const triggers = await findExploreTriggers(page, opts.dontClick ?? [], driver.roots.get(got.here) ?? []).catch(() => [] as TriggerCandidate[])
            for (const t of triggers) driver.roles.set(t.selector, t.role)
            const links: string[] = []
            for (const { href, label } of got.links) {
              if (isDestructiveLabel(label)) continue
              const next = normalizeLink(href, page.url())
              if (next) links.push(next)
            }
            return { page: { path: got.here, label: got.title, triggers }, links }
          },
        },
        {
          seeds,
          patterns: opts.routePatterns ?? [],
          statics: [...origin].filter(([, from]) => from === 'code').map(([p]) => p),
          maxStates: Number.isFinite(stateBudget) ? stateBudget : maxPages * Math.max(maxStates, 1),
          maxDepth: opts.maxDepth ?? 1,
          maxTriggers: Math.max(maxStates, 1),
          routesDeadline,
          deadline,
          maxLoads: maxPages * LOADS_PER_PAGE,
          admit: (p) => !only && scoped(p) && normalizeLink(p, opts.baseUrl) === p,
          now,
          seen: stateKeys,
          clicked,
          signal: opts.signal,
          onLinked: (p, from) => {
            record?.linked.add(p)
            if (!origin.has(p)) origin.set(p, from)
          },
          // Opened as the code route's example: it counts as a code route, reached through a link.
          onExample: (_pattern, p) => origin.set(p, 'code'),
          onState: (s) => progress(`${s.kind} ${s.label}`),
          progress,
        },
      )
      for (const p of explored.pages) surfaces.push({ key: surfaceKey(p.path, []), kind: 'page', path: p.path, steps: [], label: p.label, domHash: shapes.get(p.path) ?? '' })
      for (const s of explored.states) surfaces.push({ key: surfaceKey(s.path, s.steps), kind: s.kind, path: s.path, steps: s.steps, label: s.label, domHash: s.key })
      for (const { path, reason } of explored.notTried) note(path, 'not_tried', { reason })
      if (record) record.stoppedBy ??= explored.stoppedBy
    } else {
    const arrayQueue: PathQueue = {
      first: (p) => void queue.unshift(p),
      keepOnly: (keep) => {
        const before = queue.length
        queue.splice(0, queue.length, ...queue.filter(keep))
        return before - queue.length
      },
    }
    // Pass 2 only re-tries pages the person named that pass 1 dropped (a slow
    // first compile, a navigation racing a click): glot.it lost /practice
    // inside a run while the same build found it on its own (2026-10-06).
    for (let pass = 1; pass <= 2; pass++) {
    if (pass === 2) {
      // As many screens as asked for: what is missing was left out, not lost.
      if (!only || surfaces.length >= stateBudget) break
      const strip = (p: string) => p.replace(/\/(?=\?|$)/, '')
      const missing = [...new Set(seeded)].filter((p) => !surfaces.some((s) => s.kind === 'page' && strip(s.path) === strip(p)))
      if (missing.length === 0) break
      progress(`retrying ${missing.join(', ')}: not captured on the first pass`)
      for (const p of missing) {
        visited.delete(p)
        visited.delete(strip(p) + '/')
        visited.delete(strip(p))
      }
      queue.push(...missing)
    }
    while (queue.length > 0 && surfaces.filter((s) => s.kind === 'page').length < maxPages) {
      if (opts.signal?.aborted) throw new Error('Stopped.')
      if (surfaces.length >= stateBudget || now() >= deadline) {
        if (record) record.stoppedBy ??= surfaces.length >= stateBudget ? 'states' : 'time'
        progress(`stopped mapping: the ${surfaces.length >= stateBudget ? 'state' : 'time'} budget ran out; ${queue.length} path(s) not tried`)
        break
      }
      const path = queue.shift() as string
      if (++loads > maxPages * LOADS_PER_PAGE) {
        progress(`stopped mapping after ${loads - 1} page loads; ${queue.length + 1} path(s) not tried`)
        queue.unshift(path)
        break
      }
      const got = await loadPage(path, arrayQueue, false)
      if (!got) continue
      const { here, title, shape, links } = got
      surfaces.push({ key: surfaceKey(here, []), kind: 'page', path: here, steps: [], label: title, domHash: shape })

      for (const { href, label } of links) {
        if (isDestructiveLabel(label)) continue
        const next = normalizeLink(href, page.url())
        if (next) enqueue(next, 'link')
      }

      // Same rule for its tabs and dialogs: a failed read skips that state only.
      const triggers = (await findTriggers(page).catch(() => [] as Trigger[])).filter((t) => !isDestructiveLabel(t.label)).slice(0, maxStates)
      for (const trigger of triggers) {
        if (opts.signal?.aborted) throw new Error('Stopped.')
        if (surfaces.length >= stateBudget) {
          if (record) record.stoppedBy ??= 'states'
          break
        }
        const step: ReplayStep = { action: 'click', selector: trigger.selector, label: trigger.label }
        try {
          await gotoPatiently(page, surfaceUrl(opts.baseUrl, here))
          await settle(page)
          await replay(page, [step])
        } catch {
          continue
        }
        const after = new URL(page.url())
        if (after.pathname + after.search !== here) {
          // The "tab" was a link in disguise; crawl it as a page.
          const next = normalizeLink(page.url(), opts.baseUrl)
          if (next) enqueue(next, 'trigger')
          continue
        }
        let kind: SurfaceKind | null
        let stateShape: string
        try {
          kind = await openedKind(page, trigger)
          if (!kind) continue
          stateShape = await domHash(page)
        } catch (err) {
          if (opts.signal?.aborted) throw err
          continue
        }
        if (seenShapes.has(stateShape)) continue
        seenShapes.add(stateShape)
        surfaces.push({
          key: surfaceKey(here, [step]),
          kind,
          path: here,
          steps: [step],
          label: `${title} › ${trigger.label}`,
          domHash: stateShape,
        })
        progress(`${kind} ${here} › ${trigger.label}`)
      }
    }
    }
    }
    // Coverage: what a budget or the page cap left in the queue was never tried.
    for (const p of queue) if (!visited.has(p)) note(p, 'not_tried')
    if (record) for (const [p, r] of record.routes) if (record.linked.has(p)) record.routes.set(p, { ...r, linked: true })
  } finally {
    await page.close()
  }
  return tidyLabels(surfaces)
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Drops the site name most page titles repeat ("Account — glot.it" →
 * "Account"), so the burndown reads as a list of screens. The site name is
 * the first or last title segment shared by at least two pages and half of
 * them. A home page titled "Site – tagline" becomes "Home". A label that
 * would collide with another keeps its full title.
 * @internal Exported for tests only.
 */
export function tidyLabels<T extends { label: string; path: string; kind: string }>(surfaces: T[]): T[] {
  const SEP = /\s+[|–—·:-]\s+/
  const pages = surfaces.filter((s) => s.kind === 'page')
  const counts = new Map<string, number>()
  for (const s of pages) {
    const parts = s.label.split(SEP).map((p) => p.trim())
    if (parts.length < 2) continue
    for (const p of new Set([parts[0]!, parts[parts.length - 1]!])) counts.set(p, (counts.get(p) ?? 0) + 1)
  }
  const site = [...counts].filter(([, n]) => n >= 2 && n * 2 >= pages.length).sort((a, b) => b[1] - a[1])[0]?.[0]
  if (!site) return surfaces
  const sep = String.raw`\s+[|–—·:-]\s+`
  const trailing = new RegExp(`${sep}${escapeRe(site)}(?=$|\\s›)`)
  const leading = new RegExp(`^${escapeRe(site)}${sep}`)
  const renamed = new Map<string, string>()
  for (const s of pages) {
    let next = s.label.replace(trailing, '')
    if (leading.test(next)) next = s.path === '/' ? 'Home' : next.replace(leading, '')
    if (next && next !== s.label) renamed.set(s.label, next)
  }
  const taken = new Set(pages.map((s) => s.label))
  const finalName = new Map<string, string>()
  for (const [from, to] of renamed) {
    if (taken.has(to) || [...finalName.values()].includes(to)) continue
    finalName.set(from, to)
  }
  return surfaces.map((s) => {
    const page = s.label.split(' › ')[0]!
    const to = finalName.get(page)
    return to ? { ...s, label: to + s.label.slice(page.length) } : s
  })
}
