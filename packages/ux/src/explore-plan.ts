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
 *   - the breadth-first walk over states, against a driver discover.ts
 *     implements with a real page;
 *   - the coverage.json the worker uploads beside the pictures.
 */

import { createHash } from 'node:crypto'
import { exploreClickVerdict } from './guard.js'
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

/** @internal Exported for tests only. Pure: the route a key groups by: ids collapsed, query and hash dropped, no trailing slash. */
export function stateRoute(path: string): string {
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
  const base = basePath.replace(/\/+$/, '')
  return `${base}/__mushi_nf_${id}`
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
}

/**
 * Pure: the controls a state offers, first to last, at most `max`. Never a
 * control whose name is a refused verb (exploreClickVerdict). Controls the
 * page marks as openers come first; among plain buttons, only an opening
 * verb ("Open", "Details", "Settings", 詳細) or a neutral name is clicked,
 * after the marked ones.
 */
export function rankTriggers(cands: readonly TriggerCandidate[], max = EXPLORE_TRIGGERS_PER_STATE): TriggerCandidate[] {
  const scored: Array<{ c: TriggerCandidate; score: number; i: number }> = []
  const seen = new Set<string>()
  cands.forEach((c, i) => {
    if (!c.selector || seen.has(c.selector)) return
    seen.add(c.selector)
    const verdict = exploreClickVerdict(c.label)
    if (verdict === 'never') return
    const score = (c.hint === 'aria' ? 0 : 2) + (verdict === 'open' ? 0 : 1)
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

/** What the driver found after loading a page and replaying clicks. */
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

export interface ExploredState {
  path: string
  steps: ReplayStep[]
  kind: Exclude<ExploreKind, 'page'>
  key: string
  label: string
  depth: number
}

export interface WalkResult {
  states: ExploredState[]
  /** Paths a "tab" or button navigated to instead of opening a state: crawl them as pages. */
  links: string[]
  /** Controls not clicked because a budget ran out. */
  notTried: number
  /** Which budget stopped the walk, if one did. */
  stoppedBy: 'states' | 'time' | null
}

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

/**
 * Breadth-first over one page's states, up to `maxDepth` clicks deep. A
 * click counts only when it shows a state the run has not seen; one that
 * navigates is handed back as a link.
 */
export async function walkStates(driver: ExploreDriver, page: { path: string; label: string; triggers: TriggerCandidate[] }, opts: WalkOptions): Promise<WalkResult> {
  const now = opts.now ?? Date.now
  const result: WalkResult = { states: [], links: [], notTried: 0, stoppedBy: null }
  const route = stateRoute(page.path)
  const frontier: Array<{ steps: ReplayStep[]; opened: Array<{ label: string; opened: ExploreKind }>; depth: number; triggers: TriggerCandidate[] }> = [
    { steps: [], opened: [], depth: 0, triggers: page.triggers },
  ]
  while (frontier.length) {
    const at = frontier.shift()!
    if (at.depth >= opts.maxDepth) continue
    const triggers = rankTriggers(at.triggers, opts.maxTriggers ?? EXPLORE_TRIGGERS_PER_STATE)
    for (const t of triggers) {
      const once = `${route}|${t.selector}`
      if (opts.clicked.has(once)) continue
      if (result.states.length >= opts.statesLeft) {
        result.stoppedBy ??= 'states'
        result.notTried++
        continue
      }
      if (now() >= opts.deadline) {
        result.stoppedBy ??= 'time'
        result.notTried++
        continue
      }
      opts.clicked.add(once)
      const step: ReplayStep = { action: 'click', selector: t.selector, label: t.label }
      const steps = [...at.steps, step]
      const got = await driver.visit(page.path, steps).catch(() => null)
      if (!got) continue
      if (stateRoute(got.landed) !== route) {
        if (!result.links.includes(got.landed)) result.links.push(got.landed)
        continue
      }
      if (got.kind === 'page' || opts.seen.has(got.key)) continue
      opts.seen.add(got.key)
      const opened = [...at.opened, { label: t.label, opened: got.kind }]
      result.states.push({ path: page.path, steps, kind: got.kind, key: got.key, label: clickPathLabel(page.label, opened), depth: at.depth + 1 })
      frontier.push({ steps, opened, depth: at.depth + 1, triggers: got.triggers })
    }
  }
  return result
}

// ── Capture order and outcomes ──────────────────────────────────────────────

/** @internal Exported for tests only. Pure: a path under the app's base path (`/me` → `/glot-it/me`), unchanged when it already is. */
export function underBase(basePath: string, path: string): string {
  const base = basePath.replace(/\/+$/, '')
  if (!base || path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`)) return path
  return `${base}${path === '/' ? '/' : path}`
}

/**
 * @internal Exported for tests only. Pure: the order states are photographed
 * in: every page first (one per route), then the states one click deep, then
 * deeper ones, each in the order the explorer found them.
 */
export function captureOrder<T extends { kind: string; steps: readonly unknown[] }>(surfaces: readonly T[]): T[] {
  return surfaces
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.kind === 'page' ? 0 : 1) - (b.s.kind === 'page' ? 0 : 1) || a.s.steps.length - b.s.steps.length || a.i - b.i)
    .map((x) => x.s)
}

/** @internal Exported for tests only. Pure: how a page answered, as a coverage outcome, or null when it loaded. */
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

export interface CoverageState {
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
export const COVERAGE_MAX_ROUTES = 600
export const COVERAGE_MAX_STATES = 600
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
