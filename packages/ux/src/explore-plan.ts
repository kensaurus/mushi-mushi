// SPDX-License-Identifier: MIT
/**
 * Screens explore (ADR 0137): the parts of the persona-driven explorer with
 * no browser in them, so they are tested on fixtures.
 *
 * The idea is Crawljax's, on Playwright: a state is a page plus the clicks
 * that reached it; a click counts only when the state changed; every state
 * is reached again by loading its page and replaying its clicks from the
 * start (a fresh page each time, so no client state leaks between states);
 * each control is clicked once per page; depth, state and time budgets stop
 * a data-heavy app from exploding.
 *
 * Here:
 *   - the state key: the page's route, the shape of its main region (roles
 *     only, names and text stripped, so an app shell's sidebar never makes
 *     every page look alike) and the open overlay's role and shape;
 *   - the not-found fingerprint: one made-up path per run, so an app's own
 *     "page not found" screen is recognised without a wording rule;
 *   - which controls to click first, and the click-path label a person reads
 *     ("Settings › Billing tab › Change plan dialog");
 *   - the two-phase walk (2026-12-09): every known route loaded once first,
 *     then the panels of the reached pages, breadth-first per page and spread
 *     fairly across pages, against a driver discover.ts implements with a
 *     real page; example values for code routes with a parameter, taken from
 *     the app's own links;
 *   - the coverage.json the worker uploads beside the pictures.
 */

import { createHash } from 'node:crypto'
import { exploreClickVerdict } from './guard.js'
import { trimTrailingSlashes } from './routes.js'
import type { ReplayStep } from './types.js'

// ── Budgets ─────────────────────────────────────────────────────────────────

export interface ExploreBudget {
  /** States (pages, tabs, dialogs, menus, sections) one run keeps, all pages together. */
  maxStates: number
  /** Clicks from a page to its deepest state (1 = what discovery always did). */
  maxDepth: number
  /** Minutes the whole exploration and its captures may take. */
  minutes: number
}

/** The defaults a capture request gets when it names no budget. */
export const EXPLORE_DEFAULTS: ExploreBudget = { maxStates: 150, maxDepth: 3, minutes: 12 }
/**
 * The most a request may ask for. 200 states is the upload's own cap per run
 * (UPLOAD_MAX_RUN_PAGES); 18 minutes stays under the worker's 20-minute
 * capture timeout, so coverage.json is always written.
 */
export const EXPLORE_LIMITS: ExploreBudget = { maxStates: 200, maxDepth: 4, minutes: 18 }
/** Controls one state offers the walk, at most. */
export const EXPLORE_TRIGGERS_PER_STATE = 12

// ── State keys ──────────────────────────────────────────────────────────────

const hash = (s: string, n = 12) => createHash('sha1').update(s).digest('hex').slice(0, n)

/**
 * Pure: the shape of an aria snapshot (Playwright's `locator.ariaSnapshot()`
 * YAML): each node's role at its depth, with names, text, attributes and
 * link targets stripped, and runs of identical siblings collapsed, so a list
 * of 3 rows and of 30 rows, or "Inbox (2)" and "Inbox (5)", read the same.
 * @internal Exported for tests.
 */
export function ariaShape(yaml: string): string {
  const out: string[] = []
  for (const raw of yaml.split(/\r?\n/)) {
    const m = /^(\s*)- ([a-z][a-z-]*)\b/.exec(raw)
    if (!m) continue
    const role = m[2]!
    // Text runs and link targets are content, not shape.
    if (role === 'text' || raw.trimStart().startsWith('- /')) continue
    // Which tab is selected and what is expanded are state, not content: they stay.
    const line = `${m[1]!.length}:${role}${/\[expanded\]/.test(raw) ? '+e' : ''}${/\[selected\]/.test(raw) ? '+s' : ''}`
    if (out[out.length - 1] !== line) out.push(line)
  }
  return out.join('\n')
}

/** Pure: the route a key groups by: ids collapsed, query and hash dropped, no trailing slash. */
function stateRoute(path: string): string {
  const q = path.search(/[?#]/)
  const pathname = q < 0 ? path : path.slice(0, q)
  const collapsed = pathname
    .split('/')
    .map((seg) => (/^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i.test(seg) ? ':id' : seg))
    .join('/')
  let end = collapsed.length
  while (end > 1 && collapsed.charCodeAt(end - 1) === 47) end--
  return collapsed.slice(0, end) || '/'
}

/**
 * Pure: a state's key. Two pages of one app shell differ by their main
 * region; a dialog differs from the page under it by its overlay. Content
 * (names, counts, rows) never changes the key.
 */
export function stateKey(path: string, mainAria: string, overlay: { role: string | null; aria: string | null } = { role: null, aria: null }): string {
  const over = overlay.role ? `${overlay.role}:${hash(ariaShape(overlay.aria ?? ''), 8)}` : '-'
  return `${stateRoute(path)}|${hash(ariaShape(mainAria))}|${over}`
}

// ── Not found ───────────────────────────────────────────────────────────────

/** What a loaded page looks like, enough to tell it is the app's not-found page. */
export interface PageFingerprint {
  finalPath: string
  title: string
  heading: string
  /** Hash of the visible text, lower-cased, digits and spaces folded. */
  textHash: string
  /** Hash of the main region's aria shape. */
  shape: string
}

/** Pure: a fingerprint from what the page showed. */
export function pageFingerprint(input: { finalPath: string; title: string; heading: string; text: string; mainAria: string }): PageFingerprint {
  const text = input.text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()
  return { finalPath: input.finalPath, title: input.title.trim(), heading: input.heading.trim(), textHash: hash(text, 16), shape: hash(ariaShape(input.mainAria)) }
}

/** Pure: a made-up path no app serves, one per run (`/__mushi_nf_<random>`), under the app's base path. */
export function notFoundProbePath(basePath: string, random: Uint8Array): string {
  const id = [...random].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12) || '0'
  return `${trimTrailingSlashes(basePath)}/__mushi_nf_${id}`
}

/**
 * Pure: the page is the app's not-found page. The same title and first
 * heading, or the same text, or (with a heading) the same main shape and
 * heading. An app that answers every path with its home page (no not-found
 * page at all) is not matched by text alone when the probe landed on "/".
 */
export function matchesNotFound(nf: PageFingerprint | null, page: PageFingerprint): boolean {
  // No fingerprint, or the made-up path was sent home: the app has no not-found page to match.
  if (!nf || stateRoute(nf.finalPath) === '/') return false
  if (nf.title && nf.heading && nf.title === page.title && nf.heading === page.heading) return true
  if (nf.textHash === page.textHash) return true
  return !!nf.heading && nf.heading === page.heading && nf.shape === page.shape
}

const FORBIDDEN_RE = /\b(403|forbidden|not authori[sz]ed|no access|access denied|permission denied|don't have (?:access|permission)|do not have (?:access|permission)|need (?:to be )?an? (?:admin|owner))\b|権限がありません|アクセス権がありません|アクセスできません/i

/** Pure: a short page that says the account may not see it (403, "no access", 権限がありません): it needs a role. */
export function looksForbidden(mainText: string): boolean {
  const t = mainText.replace(/\s+/g, ' ').trim()
  return t.length > 0 && t.length <= 600 && FORBIDDEN_RE.test(t)
}

// ── Which controls to click ─────────────────────────────────────────────────

/** A control on the page that may open a state. */
export interface TriggerCandidate {
  /** Playwright selector replay uses. */
  selector: string
  label: string
  role: string
  /**
   * How the page says it opens something: an ARIA attribute (tab,
   * aria-haspopup, aria-expanded, aria-controls, a menu item, a summary),
   * or 'none' for a plain button.
   */
  hint: 'aria' | 'none'
  /**
   * 'shell' = outside the page's main region (the header's account menu, a
   * project switcher): every page shows it, so it ranks last and is clicked
   * once per run, not once per page. Absent = the page's own control.
   */
  scope?: 'main' | 'shell'
}

/**
 * Pure: the controls a state offers, first to last, at most `max`. Never a
 * control whose name is a refused verb (exploreClickVerdict). Controls the
 * page marks as openers come first; among plain buttons, only an opening
 * verb ("Open", "Details", "Settings", 詳細) or a neutral name is clicked,
 * after the marked ones. The app shell's controls come after the page's own.
 * @internal Exported for tests.
 */
export function rankTriggers(cands: readonly TriggerCandidate[], max = EXPLORE_TRIGGERS_PER_STATE): TriggerCandidate[] {
  const scored: Array<{ c: TriggerCandidate; score: number; i: number }> = []
  const seen = new Set<string>()
  cands.forEach((c, i) => {
    if (!c.selector || seen.has(c.selector)) return
    seen.add(c.selector)
    const verdict = exploreClickVerdict(c.label)
    if (verdict === 'never') return
    const score = (c.scope === 'shell' ? 4 : 0) + (c.hint === 'aria' ? 0 : 2) + (verdict === 'open' ? 0 : 1)
    scored.push({ c, score, i })
  })
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).slice(0, Math.max(0, max)).map((x) => x.c)
}

// ── Labels ──────────────────────────────────────────────────────────────────

/** What a click opened. `section` is an accordion or an expanded region. */
export type ExploreKind = 'page' | 'tab' | 'dialog' | 'menu' | 'section'

const KIND_WORD: Record<Exclude<ExploreKind, 'page'>, string> = { tab: 'tab', dialog: 'dialog', menu: 'menu', section: 'section' }

/**
 * Pure: the click path a person reads: the page's name, then each click with
 * what it opened, joined by ' › ' ("Settings › Billing tab › Change plan
 * dialog"). A label that already ends with the word keeps it once.
 * @internal Exported for tests.
 */
export function clickPathLabel(page: string, steps: ReadonlyArray<{ label: string; opened: ExploreKind }>): string {
  const parts = [page.trim() || 'Page']
  for (const s of steps) {
    const label = s.label.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Unnamed control'
    if (s.opened === 'page') {
      parts.push(label)
      continue
    }
    const word = KIND_WORD[s.opened]
    parts.push(new RegExp(`\\b${word}$`, 'i').test(label) ? label : `${label} ${word}`)
  }
  return parts.join(' › ')
}

/**
 * Pure: the upload key of a state: its page path plus `?panel=<slug>`
 * (`panel` is a view parameter the scorecard keeps, so a dialog never
 * collides with its page). A page keeps its own path.
 */
export function stateUploadKey(path: string, steps: readonly ReplayStep[]): string {
  if (!steps.length) return path
  const raw = steps.map((s) => s.label).join(' > ')
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'state'
  const q = path.indexOf('?')
  const pathname = q < 0 ? path : path.slice(0, q)
  return `${pathname}?panel=${slug}-${hash(`${path} ${raw}`, 6)}`
}

// ── The walk ────────────────────────────────────────────────────────────────

/** @internal Exported for tests. What the driver found after loading a page and replaying clicks. */
export interface VisitedState {
  /** stateKey of what is on screen. */
  key: string
  /** The path the page shows now (a click that navigated shows another). */
  landed: string
  /** What the last click opened; 'page' for the page itself. */
  kind: ExploreKind
  /** Controls on screen: inside the open overlay when there is one. */
  triggers: TriggerCandidate[]
}

/** discover.ts implements this with a real page; the tests with a map of states. */
export interface ExploreDriver {
  /** Load `path` fresh and replay `steps`; null when a step could not be replayed. */
  visit(path: string, steps: readonly ReplayStep[]): Promise<VisitedState | null>
}

interface ExploredState {
  path: string
  steps: ReplayStep[]
  kind: Exclude<ExploreKind, 'page'>
  key: string
  label: string
  depth: number
}

/** @internal What walkStates returns; exported with its signature. */
export interface WalkResult {
  states: ExploredState[]
  /** Paths a "tab" or button navigated to instead of opening a state: crawl them as pages. */
  links: string[]
  /** Controls not clicked because a budget ran out. */
  notTried: number
  /** Which budget stopped the walk, if one did. */
  stoppedBy: 'states' | 'time' | null
}

/** @internal What walkStates takes; exported with its signature. */
export interface WalkOptions {
  maxDepth: number
  /** States this walk may still add (the run's budget minus what it holds). */
  statesLeft: number
  /** Epoch ms past which no click starts. */
  deadline: number
  now?: () => number
  /** State keys the run already holds (every page's), shared across pages. */
  seen: Set<string>
  /** `<route>|<selector>` already clicked in this run: each control once per page. */
  clicked: Set<string>
  maxTriggers?: number
}

interface FrontierNode {
  steps: ReplayStep[]
  opened: Array<{ label: string; opened: ExploreKind }>
  depth: number
  /** Ranked once, when the node is first reached. */
  triggers: TriggerCandidate[]
  /** The next trigger to try. */
  next: number
}

/**
 * One page's breadth-first walk, resumable: `advance` clicks until it has
 * added `cap` states, its time slice ends or its controls run out, and leaves
 * the rest where it stopped, so a later turn goes on from there.
 */
class PageWalk {
  readonly route: string
  private readonly frontier: FrontierNode[]
  readonly links: string[] = []

  constructor(
    private readonly driver: ExploreDriver,
    readonly page: { path: string; label: string; triggers: TriggerCandidate[] },
    private readonly opts: Pick<WalkOptions, 'maxDepth' | 'seen' | 'clicked' | 'maxTriggers'>,
  ) {
    this.route = stateRoute(page.path)
    this.frontier = [{ steps: [], opened: [], depth: 0, triggers: rankTriggers(page.triggers, opts.maxTriggers ?? EXPLORE_TRIGGERS_PER_STATE), next: 0 }]
  }

  /** A shell control is clicked once per run; the page's own controls once per page. */
  private onceKey(t: TriggerCandidate): string {
    return t.scope === 'shell' ? `*|${t.selector}` : `${this.route}|${t.selector}`
  }

  /** Controls still waiting to be clicked. */
  remaining(): number {
    let n = 0
    for (const node of this.frontier) {
      if (node.depth >= this.opts.maxDepth) continue
      for (let i = node.next; i < node.triggers.length; i++) if (!this.opts.clicked.has(this.onceKey(node.triggers[i]!))) n++
    }
    return n
  }

  get open(): boolean {
    return this.remaining() > 0
  }

  /**
   * Clicks until `cap` new states, `until` (epoch ms), or the run's state
   * budget (`left()`) stops it; which one did, or 'done' when nothing is left.
   */
  async advance(cap: number, until: number, left: () => number, now: () => number, out: ExploredState[]): Promise<{ clicks: number; stop: 'states' | 'time' | 'done' }> {
    let added = 0
    let clicks = 0
    while (this.frontier.length) {
      const at = this.frontier[0]!
      if (at.depth >= this.opts.maxDepth) {
        this.frontier.shift()
        continue
      }
      while (at.next < at.triggers.length) {
        const t = at.triggers[at.next]!
        const once = this.onceKey(t)
        if (this.opts.clicked.has(once)) {
          at.next++
          continue
        }
        if (added >= cap || left() <= 0) return { clicks, stop: 'states' }
        if (now() >= until) return { clicks, stop: 'time' }
        at.next++
        this.opts.clicked.add(once)
        clicks++
        const step: ReplayStep = { action: 'click', selector: t.selector, label: t.label }
        const steps = [...at.steps, step]
        const got = await this.driver.visit(this.page.path, steps).catch(() => null)
        if (!got) continue
        if (stateRoute(got.landed) !== this.route) {
          if (!this.links.includes(got.landed)) this.links.push(got.landed)
          continue
        }
        if (got.kind === 'page' || this.opts.seen.has(got.key)) continue
        this.opts.seen.add(got.key)
        const opened = [...at.opened, { label: t.label, opened: got.kind }]
        out.push({ path: this.page.path, steps, kind: got.kind, key: got.key, label: clickPathLabel(this.page.label, opened), depth: at.depth + 1 })
        added++
        this.frontier.push({ steps, opened, depth: at.depth + 1, triggers: rankTriggers(got.triggers, this.opts.maxTriggers ?? EXPLORE_TRIGGERS_PER_STATE), next: 0 })
      }
      this.frontier.shift()
    }
    return { clicks, stop: 'done' }
  }
}

/**
 * Breadth-first over one page's states, up to `maxDepth` clicks deep. A
 * click counts only when it shows a state the run has not seen; one that
 * navigates is handed back as a link. (Explore walks pages through
 * exploreRoutesThenPanels; this is one page's walk on its own.)
 * @internal Exported for tests.
 */
export async function walkStates(driver: ExploreDriver, page: { path: string; label: string; triggers: TriggerCandidate[] }, opts: WalkOptions): Promise<WalkResult> {
  const now = opts.now ?? Date.now
  const walk = new PageWalk(driver, page, opts)
  const states: ExploredState[] = []
  const { stop } = await walk.advance(Number.POSITIVE_INFINITY, opts.deadline, () => opts.statesLeft - states.length, now, states)
  return { states, links: walk.links, notTried: walk.remaining(), stoppedBy: stop === 'done' ? null : stop }
}

interface PanelsOptions extends Omit<WalkOptions, 'statesLeft'> {
  /** States the panel phase may add, all pages together. */
  statesLeft: number
  onState?: (s: ExploredState) => void
  /** Stops between turns (the studio's Stop button). */
  signal?: AbortSignal
}

/**
 * Phase 2 (ADR 0137, 2026-12-09): the tabs, dialogs, menus and sections of
 * every reached page, spread fairly. Pages take turns in the order given
 * (most-linked first); each turn's cap is the states left over the pages
 * still waiting (rounded up, at least 1), and its time slice the time left over the
 * same. A page that stops at its cap or slice goes on at its next turn, so
 * what a quiet page leaves goes to the busy ones. One page whose replays
 * settle slowly cannot eat the window.
 */
async function walkPanels(driver: ExploreDriver, pages: ReadonlyArray<{ path: string; label: string; triggers: TriggerCandidate[] }>, opts: PanelsOptions): Promise<WalkResult> {
  const now = opts.now ?? Date.now
  const walks = pages.map((p) => new PageWalk(driver, p, opts))
  const states: ExploredState[] = []
  const left = () => opts.statesLeft - states.length
  let stoppedBy: WalkResult['stoppedBy'] = null
  outer: for (;;) {
    const active = walks.filter((w) => w.open)
    if (!active.length) break
    let clicks = 0
    for (const [i, w] of active.entries()) {
      if (opts.signal?.aborted) throw new Error('Stopped.')
      if (left() <= 0) {
        stoppedBy = 'states'
        break outer
      }
      const t = now()
      if (t >= opts.deadline) {
        stoppedBy = 'time'
        break outer
      }
      const waiting = active.length - i
      // Rounded up, so the pages first in line (most-linked) take the odd state.
      const cap = Math.max(1, Math.ceil(left() / waiting))
      const slice = Math.min(opts.deadline, t + (opts.deadline - t) / waiting)
      const before = states.length
      const r = await w.advance(cap, slice, left, now, states)
      clicks += r.clicks
      for (const s of states.slice(before)) opts.onState?.(s)
    }
    // A round with no click at all (every slice already over) cannot make the next one differ.
    if (!clicks) {
      stoppedBy = 'time'
      break
    }
  }
  const links: string[] = []
  for (const w of walks) for (const l of w.links) if (!links.includes(l)) links.push(l)
  return { states, links, notTried: walks.reduce((n, w) => n + w.remaining(), 0), stoppedBy: walks.some((w) => w.open) ? stoppedBy : null }
}

// ── Phase 1: every route once ───────────────────────────────────────────────

/**
 * Pure: a code route's segments in one spelling, as the server's coverage
 * keys read them: `(group)` folders dropped; `[id]`, `[...rest]`, `:id` and
 * `*` are parameters.
 */
function routeSegments(route: string): Array<{ param: boolean; text: string }> {
  const q = route.search(/[?#]/)
  return (q < 0 ? route : route.slice(0, q))
    .split('/')
    .filter(Boolean)
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => ({ param: /^\[[^\]]+\]$/.test(s) || /^:./.test(s) || s === '*', text: s }))
}

/** Pure: the route has a parameter (`/reports/[id]`, `/team/:id`, `/files/*`). */
export function isDynamicRoute(route: string): boolean {
  return routeSegments(route).some((s) => s.param)
}

/**
 * Pure: `path` (a real address) is a page of the code route `pattern`: the
 * same number of segments, the literal ones equal, each parameter filled
 * with a real value. A catch-all takes one segment here, so the page folds
 * into the same coverage row however the server reads it.
 * @internal Exported for tests.
 */
export function matchesRoutePattern(pattern: string, path: string): boolean {
  const p = routeSegments(pattern)
  const k = routeSegments(path)
  if (!p.some((s) => s.param) || p.length !== k.length || k.some((s) => s.param)) return false
  return p.every((seg, i) => seg.param || seg.text === k[i]!.text)
}

/** Pure: a path without query, hash or trailing slash (ids kept). */
function stateRouteLiteral(path: string): string {
  const q = path.search(/[?#]/)
  return trimTrailingSlashes(q < 0 ? path : path.slice(0, q)) || '/'
}

/** Where a path sits in phase 1's queue: what a redirect led to, then seeds, then example values, then links. */
type RouteTier = 'next' | 'seed' | 'example' | 'link'
const TIER_RANK: Record<RouteTier, number> = { next: 0, seed: 1, example: 2, link: 3 }

/**
 * Phase 1's queue. Seeds keep their order; a link joins only when no path of
 * its route (ids collapsed: `/reports/<uuid>` is `/reports/:id`) is queued or
 * loaded, so a list of 50 reports costs one load, not 50.
 *
 * @internal Exported for tests.
 */
export class RouteQueue {
  private items: Array<{ path: string; rank: number }> = []
  private readonly done = new Set<string>()
  private readonly keys = new Set<string>()

  /** Queue `path`; false when it is already queued, loaded, or (a link) its route is. */
  add(path: string, tier: RouteTier): boolean {
    if (this.done.has(path)) return false
    const at = this.items.findIndex((x) => x.path === path)
    if (at >= 0) {
      if (tier !== 'next') return false
      this.items.splice(at, 1)
    }
    const key = stateRoute(path)
    if (tier === 'link' && at < 0 && this.keys.has(key)) return false
    this.keys.add(key)
    const rank = TIER_RANK[tier]
    const before = tier === 'next' ? 0 : this.items.findIndex((x) => x.rank > rank)
    this.items.splice(before < 0 ? this.items.length : before, 0, { path, rank })
    return true
  }

  /** The next path to load (marked loaded). */
  next(): string | undefined {
    const it = this.items.shift()
    if (it) this.done.add(it.path)
    return it?.path
  }

  /** Keeps only the queued paths `keep` accepts; how many were dropped. */
  keepOnly(keep: (path: string) => boolean): number {
    const before = this.items.length
    this.items = this.items.filter((x) => keep(x.path))
    return before - this.items.length
  }

  get size(): number {
    return this.items.length
  }

  /** Every path still queued, first to last. */
  paths(): string[] {
    return this.items.map((x) => x.path)
  }
}

/** A page phase 1 reached: where it is, its name, and the controls it shows as it loads. */
interface ReachedPage {
  path: string
  label: string
  triggers: TriggerCandidate[]
}

/** discover.ts implements `load` with a real page; the tests with a map of routes. */
export interface RoutesFirstDriver extends ExploreDriver {
  /**
   * Load `path` once, settle briefly, click nothing; note how it ended (the
   * loader keeps coverage). A reached page comes back with its controls and
   * the same-origin paths it links to. The loader may queue a redirect's
   * target first, or drop the queue behind a sign-in wall.
   */
  load(path: string, queue: RouteQueue): Promise<{ page?: ReachedPage; links?: readonly string[] } | null>
}

/** Share of the mapping window phase 1 may take; what it leaves goes to panels. */
export const EXPLORE_ROUTES_SHARE = 0.55
/** Share of the state budget pages fill before panels get theirs; what panels leave goes back to pages. */
const EXPLORE_PAGES_SHARE = 0.6

interface RoutesFirstOptions {
  /** Paths to load, in order (start, code, sitemap, visitors). */
  seeds: readonly string[]
  /** Code routes with a parameter, under the base path; each gets an example from a link the app showed. */
  patterns?: readonly string[]
  /** Static code routes, under the base path (never an example for a pattern). */
  statics?: readonly string[]
  /** States (pages included) the run keeps. */
  maxStates: number
  maxDepth: number
  maxTriggers?: number
  /** Epoch ms past which phase 1 loads no new route. */
  routesDeadline: number
  /** Epoch ms past which nothing new starts. */
  deadline: number
  /** Page loads phase 1 may make in all: a hard stop for any loop. */
  maxLoads: number
  /** A link may be queued (in scope, not a page the person ruled out). */
  admit?: (path: string) => boolean
  now?: () => number
  seen: Set<string>
  clicked: Set<string>
  signal?: AbortSignal
  /** Every same-origin path a page linked to, or a click led to (coverage's `linked`). */
  onLinked?: (path: string, from: 'link' | 'trigger') => void
  /** A pattern got its example value. */
  onExample?: (pattern: string, path: string) => void
  onState?: (s: ExploredState) => void
  progress?: (msg: string) => void
}

interface RoutesFirstResult {
  /** Pages kept as surfaces, most-linked first. */
  pages: ReachedPage[]
  /** Pages reached (and noted) but not kept: the state budget was full. */
  unkept: ReachedPage[]
  states: ExploredState[]
  /** Each code pattern's example, as loaded. */
  examples: Map<string, string>
  /** Paths still queued when time or the load cap ran out, with why. */
  notTried: Array<{ path: string; reason: string }>
  stoppedBy: 'states' | 'time' | null
}

/**
 * The explorer's two phases (ADR 0137, amended 2026-12-09).
 *
 * Phase 1, routes first: every known route is loaded once, no clicks (seeds,
 * then example values for code routes with a parameter, then links found on
 * reached pages, one per route), until the queue is empty, its share of the
 * window ends (`routesDeadline`) or the load cap is hit.
 *
 * Phase 2, panels: the reached pages, most-linked first, share the rest of
 * the state budget and the window (walkPanels). Pages fill at most
 * EXPLORE_PAGES_SHARE of the state budget first; what panels leave goes back
 * to the pages that did not fit. Links a click led to are loaded after, while
 * time is left. What is still queued at the end is not_tried, with why.
 */
export async function exploreRoutesThenPanels(driver: RoutesFirstDriver, opts: RoutesFirstOptions): Promise<RoutesFirstResult> {
  const now = opts.now ?? Date.now
  const progress = opts.progress ?? (() => {})
  const admit = opts.admit ?? (() => true)
  const queue = new RouteQueue()
  for (const s of opts.seeds) queue.add(s, 'seed')
  const patterns = (opts.patterns ?? []).filter(isDynamicRoute)
  const statics = opts.statics ?? []
  const examples = new Map<string, string>()
  const reached: Array<ReachedPage & { order: number }> = []
  /** Distinct pages linking to each route (ids collapsed). */
  const inbound = new Map<string, number>()
  let loads = 0
  let stoppedBy: RoutesFirstResult['stoppedBy'] = null

  const takeLinks = (links: readonly string[], from: 'link' | 'trigger') => {
    const keys = new Set<string>()
    for (const l of links) {
      opts.onLinked?.(l, from)
      const key = stateRoute(l)
      if (!keys.has(key)) {
        keys.add(key)
        inbound.set(key, (inbound.get(key) ?? 0) + 1)
      }
      if (!admit(l)) continue
      const pattern = patterns.find((p) => matchesRoutePattern(p, l))
      if (pattern && !statics.some((s) => stateRouteLiteral(s) === stateRouteLiteral(l))) {
        // A code route with a parameter takes the first real link to it; the rest of its links are the same template.
        if (examples.has(pattern)) continue
        examples.set(pattern, l)
        opts.onExample?.(pattern, l)
        queue.add(l, 'example')
        progress(`${pattern}: opening it as ${l}, from a link in the app`)
        continue
      }
      queue.add(l, 'link')
    }
  }

  const loadRoutes = async (until: number): Promise<'time' | 'loads' | null> => {
    while (queue.size) {
      if (opts.signal?.aborted) throw new Error('Stopped.')
      if (now() >= until) return 'time'
      if (loads >= opts.maxLoads) return 'loads'
      const path = queue.next()!
      loads++
      const got = await driver.load(path, queue).catch(() => null)
      if (got?.page) reached.push({ ...got.page, order: reached.length })
      if (got?.links) takeLinks(got.links, 'link')
    }
    return null
  }

  // Phase 1: routes first.
  progress(`loading ${queue.size} known route(s) first, then opening panels`)
  const cutBy = await loadRoutes(Math.min(opts.routesDeadline, opts.deadline))
  if (cutBy === 'time') {
    stoppedBy = 'time'
    progress(`the route pass used its share of the time box; ${queue.size} route(s) wait for any time panels leave`)
  }

  // Which pages are kept: most-linked first, at most the pages' share while panels still need theirs.
  const rank = (p: ReachedPage & { order: number }) => inbound.get(stateRoute(p.path)) ?? 0
  const byLinks = [...reached].sort((a, b) => rank(b) - rank(a) || a.order - b.order)
  const pageCap = reached.length > opts.maxStates * EXPLORE_PAGES_SHARE ? Math.max(1, Math.floor(opts.maxStates * EXPLORE_PAGES_SHARE)) : reached.length
  const pages: ReachedPage[] = byLinks.slice(0, Math.min(pageCap, opts.maxStates))
  const unkept: Array<ReachedPage & { order: number }> = byLinks.slice(pages.length)
  progress(`${reached.length} page(s) reached in ${loads} load(s); opening their panels`)

  // Phase 2: panels, spread over the kept pages.
  const walk = await walkPanels(driver, pages, {
    maxDepth: opts.maxDepth,
    statesLeft: Math.max(0, opts.maxStates - pages.length),
    deadline: opts.deadline,
    now,
    seen: opts.seen,
    clicked: opts.clicked,
    maxTriggers: opts.maxTriggers,
    onState: opts.onState,
    signal: opts.signal,
  })
  stoppedBy ??= walk.stoppedBy

  // Pages a click led to, and routes phase 1 had no time for, while time is left.
  const before = reached.length
  takeLinks(walk.links, 'trigger')
  const tail = await loadRoutes(opts.deadline)
  if (tail === 'time') stoppedBy ??= 'time'
  unkept.push(...reached.slice(before))

  // What panels left of the state budget goes back to pages that did not fit.
  const room = Math.max(0, opts.maxStates - pages.length - walk.states.length)
  const extra = unkept.splice(0, room)
  pages.push(...extra)
  if (unkept.length) progress(`${unkept.length} reached page(s) not kept: the state budget is full`)

  const reason = tail === 'loads' ? "The run's page-load cap ran out before this route." : 'The time box ran out before this route was loaded.'
  const notTried = queue.paths().map((path) => ({ path, reason }))
  return { pages, unkept, states: walk.states, examples, notTried, stoppedBy }
}

// ── Capture order and outcomes ──────────────────────────────────────────────

/** Pure: a path under the app's base path (`/me` → `/glot-it/me`), unchanged when it already is. */
export function underBase(basePath: string, path: string): string {
  const base = trimTrailingSlashes(basePath)
  if (!base || path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`)) return path
  return `${base}${path === '/' ? '/' : path}`
}

/** Pure: the inverse of underBase, a path as the app's code names it (`/glot-it/me` → `/me`); unchanged outside the base path. */
export function appRelative(basePath: string, path: string): string {
  const base = trimTrailingSlashes(basePath)
  if (!base) return path
  if (path === base) return '/'
  return path.startsWith(`${base}/`) || path.startsWith(`${base}?`) ? path.slice(base.length).replace(/^\?/, '/?') : path
}

/**
 * Pure: the order states are photographed
 * in: every page first (one per route), then the states one click deep, then
 * deeper ones, each in the order the explorer found them.
 */
export function captureOrder<T extends { kind: string; steps: readonly unknown[] }>(surfaces: readonly T[]): T[] {
  return surfaces
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.kind === 'page' ? 0 : 1) - (b.s.kind === 'page' ? 0 : 1) || a.s.steps.length - b.s.steps.length || a.i - b.i)
    .map((x) => x.s)
}

/** Pure: how a page answered, as a coverage outcome, or null when it loaded. */
export function httpOutcome(status: number): RouteOutcome | null {
  if (status === 401) return 'needs_sign_in'
  if (status === 403) return 'forbidden'
  if (status === 404 || status === 410) return 'not_found'
  if (status >= 400) return 'error'
  return null
}

// ── coverage.json ───────────────────────────────────────────────────────────

/** How one page the explorer tried ended. */
export type RouteOutcome = 'reached' | 'redirected' | 'needs_sign_in' | 'forbidden' | 'not_found' | 'error' | 'not_tried' | 'same_as_another'

/** How a page entered the explorer's queue. */
export type RouteOrigin = 'start' | 'code' | 'sitemap' | 'visitor' | 'link' | 'trigger' | 'redirect'

export interface CoverageRoute {
  path: string
  outcome: RouteOutcome
  origin: RouteOrigin
  /** A link or a click elsewhere in the app led here (false = only loaded directly). */
  linked: boolean
  finalPath?: string
  reason?: string
}

interface CoverageState {
  path: string
  /** The upload key of its picture (stateUploadKey), when it was photographed. */
  surfaceKey: string | null
  label: string
  kind: ExploreKind
  /** The labels of the clicks that reached it, in order. */
  steps: string[]
}

export interface CoverageFile {
  version: 1
  persona: { id: string | null; label: string } | null
  budget: ExploreBudget
  stoppedBy: 'states' | 'time' | null
  codeRoutes: string[]
  sitemap: string[]
  routes: CoverageRoute[]
  states: CoverageState[]
}

/** The server's caps on one coverage upload (ux-capture-coverage.ts). */
const COVERAGE_MAX_ROUTES = 600
const COVERAGE_MAX_STATES = 600
const COVERAGE_MAX_SOURCES = 1000

/** Pure: the file, capped and cleaned (every label one plain line). */
export function coverageFile(input: Omit<CoverageFile, 'version'>): CoverageFile {
  const line = (s: string, n: number) => s.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
  const path = (s: string) => line(s, 300)
  return {
    version: 1,
    persona: input.persona ? { id: input.persona.id, label: line(input.persona.label, 80) } : null,
    budget: input.budget,
    stoppedBy: input.stoppedBy,
    codeRoutes: [...new Set(input.codeRoutes.map(path))].slice(0, COVERAGE_MAX_SOURCES),
    sitemap: [...new Set(input.sitemap.map(path))].slice(0, COVERAGE_MAX_SOURCES),
    routes: input.routes.slice(0, COVERAGE_MAX_ROUTES).map((r) => ({
      path: path(r.path),
      outcome: r.outcome,
      origin: r.origin,
      linked: r.linked,
      ...(r.finalPath ? { finalPath: path(r.finalPath) } : {}),
      ...(r.reason ? { reason: line(r.reason, 200) } : {}),
    })),
    states: input.states.slice(0, COVERAGE_MAX_STATES).map((s) => ({ path: path(s.path), surfaceKey: s.surfaceKey ? path(s.surfaceKey) : null, label: line(s.label, 300), kind: s.kind, steps: s.steps.slice(0, 8).map((x) => line(x, 60)) })),
  }
}
