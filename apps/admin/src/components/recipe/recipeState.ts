/**
 * FILE: apps/admin/src/components/recipe/recipeState.ts
 * PURPOSE: Pure presentation rules for the App Recipe page (Plan 019 §3):
 *          the five element states → chip tone, glyph and label, the lane
 *          taxonomy, and a stable element order for the list fallback.
 *
 *          Fail-closed by construction: `elementStateMeta()` is a switch whose
 *          DEFAULT branch is `unknown`. A state the console does not recognise
 *          (a new server value, a typo, `"constructor"`) renders as unknown —
 *          never as ok, and `unknown` never uses a green tone.
 *
 *          Labels are the console's check words (lib/statusWords.ts, consistency
 *          pass 2026-12-06): OK, Needs you, Not checked. The card's description
 *          and its time line say which kind of "Not checked" (never ran, old,
 *          not set up, the check did not finish); the state ids stay as the
 *          server sends them.
 *          An element can never read OK without a check time
 *          (`orderedRecipeElements`), and an unknown element that WAS checked
 *          reads "Not confirmed", never "Not checked yet" next to "Checked 3
 *          days ago".
 */

import { RECIPE_ELEMENT_KEYS } from '../../lib/recipeTypes'
import type {
  ElementState,
  RecipeElementKey,
  RecipeElementSummary,
  RecipeLane,
} from '../../lib/recipeTypes'
import type { CHIP_TONE } from '../../lib/chipTone'
import type { RunStatus } from '../signal/StatusMark'
import { consoleDate } from '../../lib/format'

export type StateGlyph = 'check' | 'triangle' | 'question' | 'ring' | 'cross'

export interface ElementStateMeta {
  /** Canonical state after normalisation (an unrecognised value becomes `unknown`). */
  state: ElementState
  label: string
  /** CHIP_TONE key — never an ok tone for anything but `ok`. */
  tone: keyof typeof CHIP_TONE
  /** Shape that carries the state without colour. */
  glyph: StateGlyph
  /** One line for tooltips / screen readers. */
  description: string
  /** Card outline: dashed for "not observed", heavier for problems. */
  cardEdge: string
}

const OK: ElementStateMeta = {
  state: 'ok',
  label: 'OK',
  tone: 'ok',
  glyph: 'check',
  description: 'Checked recently, and nothing needs fixing.',
  // Green edge: every box reads red, amber or green at a glance (journeys 2026-10-27).
  cardEdge: 'border-2 border-ok/45',
}

const DRIFT: ElementStateMeta = {
  state: 'drift',
  label: 'Needs you',
  tone: 'warn',
  glyph: 'triangle',
  description: 'Something here does not match what your app expects. The card says what and how to fix it.',
  cardEdge: 'border-2 border-warn/60',
}

const UNKNOWN: ElementStateMeta = {
  state: 'unknown',
  label: 'Not checked',
  tone: 'neutral',
  glyph: 'question',
  description: 'Mushi Mushi has not checked this yet, so it is not a pass.',
  cardEdge: 'border-2 border-dashed border-edge',
}

/** `unknown` for an element that WAS checked: the result is old or could not decide. */
const UNCONFIRMED: ElementStateMeta = {
  ...UNKNOWN,
  label: 'Not checked',
  description: 'Checked, but the result is out of date or could not decide. Not a pass.',
}

const NOT_CONNECTED: ElementStateMeta = {
  state: 'not_connected',
  label: 'Not checked',
  tone: 'neutral',
  glyph: 'ring',
  description: 'Not set up yet. It is optional; the card says how to set it up.',
  cardEdge: 'border border-dashed border-edge-subtle',
}

const ERROR: ElementStateMeta = {
  state: 'error',
  label: 'Not checked',
  tone: 'danger',
  glyph: 'cross',
  description: 'The last check could not finish, so Mushi Mushi cannot say if this works.',
  cardEdge: 'border-2 border-danger/60',
}

/**
 * Map any server value to its presentation. Explicit switch, not a lookup
 * table, so prototype keys and new values cannot resolve to anything but the
 * `unknown` default. Pass the element's `lastCheckedAt` so an unknown that
 * was checked reads "Not confirmed" instead of "Not checked yet".
 */
export function elementStateMeta(raw: unknown, lastCheckedAt?: string | null): ElementStateMeta {
  const meta = baseStateMeta(raw)
  return meta.state === 'unknown' && lastCheckedAt ? UNCONFIRMED : meta
}

function baseStateMeta(raw: unknown): ElementStateMeta {
  switch (raw) {
    case 'ok':
      return OK
    case 'drift':
      return DRIFT
    case 'not_connected':
      return NOT_CONNECTED
    case 'error':
      return ERROR
    case 'unknown':
      return UNKNOWN
    default:
      return UNKNOWN
  }
}

const SEVERITY_RANK: Record<ElementState, number> = {
  error: 4,
  drift: 3,
  unknown: 2,
  not_connected: 1,
  ok: 0,
}

/**
 * Worst of several states (error > drift > unknown > not_connected > ok),
 * each normalised first — so an unrecognised value counts as unknown, and the
 * header can never claim OK while a card on the page shows something worse.
 * @internal Exported for tests.
 */
export function worstState(states: readonly unknown[]): ElementState {
  if (states.length === 0) return 'unknown'
  let worst: ElementState = 'ok'
  for (const raw of states) {
    const s = elementStateMeta(raw).state
    if (SEVERITY_RANK[s] > SEVERITY_RANK[worst]) worst = s
  }
  return worst
}

/** The mark of a part's state. Only `ok` is green, and amber waits for the person. */
export function partStatus(state: ElementState): RunStatus {
  return state === 'ok' ? 'passed' : state === 'drift' ? 'waiting' : state === 'error' ? 'failed' : 'idle'
}

/** The parts worst first; parts in the same state keep their order. */
export function worstFirst(elements: readonly RecipeElementSummary[]): RecipeElementSummary[] {
  const rank = (e: RecipeElementSummary) => SEVERITY_RANK[elementStateMeta(e.state).state]
  return [...elements].sort((a, b) => rank(b) - rank(a))
}

export const RECIPE_LANES: ReadonlyArray<{ id: RecipeLane; label: string; hint: string }> = [
  { id: 'sources', label: 'Sources', hint: 'Schema, design and pages' },
  { id: 'build', label: 'Build', hint: 'Automated checks and CI builds' },
  { id: 'deploy', label: 'Deploy', hint: 'What is live, and where' },
  { id: 'runtime', label: 'Runtime', hint: 'Variables and tools' },
]

/** Lane each element sits in on the canvas (fixed layout, Plan 019 §3). */
const ELEMENT_LANE: Record<RecipeElementKey, RecipeLane> = {
  schema: 'sources',
  design: 'sources',
  routes: 'sources',
  gates: 'build',
  ci: 'build',
  deploy: 'deploy',
  env: 'runtime',
  integrations: 'runtime',
}

/**
 * What produces each card's state, in one line, so "Needs attention" always
 * says which check said so and when it runs (the times are the pg_cron
 * schedules in the migrations).
 */
export const ELEMENT_CHECKED_BY: Record<RecipeElementKey, string> = {
  schema: 'The schema scanner reads your Supabase schema daily (03:05 UTC) and compares it with the previous read.',
  design: 'The design scan reads your repo daily (03:35 UTC) and compares its styles with the tokens in mushi.recipe.json.',
  routes: 'The app map and its route checks, run with "Run audit" on the Front to back check page.',
  gates: 'Every automated check of the front to back check, each on its own schedule.',
  ci: 'Your latest GitHub Actions run on the default branch, read live.',
  deploy: 'Probes of the deploy targets declared in mushi.recipe.json.',
  env: 'The env var names set in your GitHub repo (names only), read live.',
  integrations: 'A health check of each connected tool, every 15 minutes.',
}

const FALLBACK_LABEL: Record<RecipeElementKey, string> = {
  schema: 'Database schema',
  design: 'Design system',
  routes: 'Pages and user flows',
  gates: 'Automated checks',
  ci: 'CI builds',
  deploy: 'What is live',
  env: 'Environment variables',
  integrations: 'Connected tools',
}

const NOT_CHECKED_REASON = 'It never ran, so this is not a pass.'

/**
 * The 8 elements in canonical lane order. A key the server left out renders
 * as an `unknown` placeholder card instead of disappearing (or turning green).
 * Every view (cards, list, header, diagram edges) reads elements through
 * here, so this is where "OK but never checked" is refused: an `ok` with no
 * check time becomes "Not checked" (the server applies the same rule).
 */
export function orderedRecipeElements(
  elements: Partial<Record<RecipeElementKey, RecipeElementSummary>> | null | undefined,
): RecipeElementSummary[] {
  return RECIPE_ELEMENT_KEYS.map((key) => {
    const found = elements?.[key]
    if (found) {
      return found.state === 'ok' && !found.lastCheckedAt ? { ...found, state: 'unknown' as const, reason: NOT_CHECKED_REASON } : found
    }
    return {
      key,
      label: FALLBACK_LABEL[key],
      lane: ELEMENT_LANE[key],
      state: 'unknown',
      reason: 'Mushi Mushi could not load this part of the recipe. Press Refresh to try again.',
      lastCheckedAt: null,
      facts: {},
      findingsCount: 0,
      links: [],
    }
  })
}

/**
 * "Checked 3 hours ago" / "Not checked yet". A null or unparseable stamp is
 * never the epoch. With no stamp, the words follow the element's state, so a
 * card never says "Check failed · Not checked yet" or "Needs attention · Not
 * checked yet".
 */
export function describeLastChecked(
  iso: string | null | undefined,
  formatRelative: (d: Date) => string,
  state?: unknown,
): { text: string; title: string | undefined } {
  if (!iso) {
    switch (state === undefined ? 'unknown' : elementStateMeta(state).state) {
      case 'error':
        return { text: 'Last check did not finish', title: undefined }
      case 'drift':
        return { text: 'Check time not recorded', title: undefined }
      case 'not_connected':
        return { text: 'Nothing to check until it is set up', title: undefined }
      default:
        return { text: 'Never ran', title: undefined }
    }
  }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { text: 'Check time unknown', title: iso }
  return { text: `Checked ${formatRelative(d)}`, title: consoleDate(d, { time: true }) }
}

/** "2 problems to fix" / "Nothing open to fix": zero only means "nothing" for an element that was actually judged. */
export function problemCountText(state: ElementState, findings: number): string {
  if (findings > 0) return `${findings.toLocaleString()} problem${findings === 1 ? '' : 's'} to fix`
  return state === 'ok' || state === 'drift' ? 'Nothing open to fix' : 'Not checked for problems'
}

/**
 * The elements the header names next to the overall chip: those in the worst
 * state. None when the worst is OK or merely "not set up" (every element is
 * optional), so the header never names a non-problem.
 */
export function elementsBehindWorst(elements: readonly RecipeElementSummary[]): RecipeElementSummary[] {
  const worst = worstState(elements.map((e) => e.state))
  if (worst === 'ok' || worst === 'not_connected') return []
  return elements.filter((e) => elementStateMeta(e.state).state === worst)
}

/** States whose card holds a real result; the others were never judged. */
const JUDGED: ReadonlySet<ElementState> = new Set(['ok', 'drift', 'error'])

/**
 * Which of a card's two status lines to show (2026-11-18: a card said "Not set up", "Nothing to
 * check until it is set up" and "Not checked for problems" at once). The chip already names an
 * unjudged state, so the check time shows only when there is one (or the check failed or found
 * drift), and the problem count only once the element was judged or has problems.
 */
export function cardStatusLines(state: ElementState, lastCheckedAt: string | null | undefined, findings: number): { checked: boolean; problems: boolean } {
  return {
    checked: Boolean(lastCheckedAt) || state === 'error' || state === 'drift',
    problems: findings > 0 || JUDGED.has(state),
  }
}

/**
 * A card's reason when its problems are counted (round 3, 2026-11-19): "2 problems to fix: Mushi
 * Mushi setup check (2). They and their fixes are under Risk checks…" sat on the card, under the
 * header's "Next step … 2 problems to fix" and over the card's own "2 problems to fix". The header
 * says it in words and the card shows a mark and the number, so a reason that only counts the
 * problems is dropped from the card (the side panel keeps it).
 */
export function cardReason(reason: string, findings: number): string {
  return findings > 0 && /^\s*[\d,]+ problems? to fix\b/i.test(reason) ? '' : reason
}

/**
 * The server's reason without a leading restatement of the chip ("Not set up. Add deploy
 * targets…" beside a "Not set up" chip reads the state twice).
 */
export function reasonAfterState(reason: string, stateLabel: string): string {
  const text = recipeReasonText(reason)
  // "Not checked yet." beside "Not checked" is the same words too.
  const lead = [`${stateLabel}.`, `${stateLabel} yet.`].find((l) => text.toLowerCase().startsWith(l.toLowerCase()))
  if (!lead) return text
  const rest = text.slice(lead.length).trim()
  return rest.length > 0 ? rest : text
}

/**
 * The server's reason, with its pointer to Risk checks matching the page: they stand in the same
 * list, so 'at the end of the page "What it is built from"' is "on this page". An older server still says
 * "the App blueprint page".
 * @internal Exported for tests.
 */
export function recipeReasonText(reason: string): string {
  return (
    reason
      .replace(/ (?:at the end of|on) the (?:page "What it is built from"|App blueprint page)/g, ' on this page')
      // The product name in full ("so Mushi can read", "Mushi knows your pages"); the server copy should follow (reported).
      .replace(/(?<![\w-]|Mushi )Mushi(?![\w-]| Mushi)/g, 'Mushi Mushi')
  )
}

/**
 * A fact's value for a card that was never judged: a 0, an empty value or "—" there is not a
 * measured zero, so it reads "not checked" (2026-11-18: "Releases 0", "Connected 0" on cards
 * that are not set up). Null when the value should show as it is.
 */
export function uncheckedFact(state: ElementState, v: string | number | boolean | null | undefined): 'not checked' | null {
  if (JUDGED.has(state)) return null
  return v === 0 || v === null || v === undefined || v === '' || v === '—' ? 'not checked' : null
}

/** Card fact value → short display string. */
export function formatFactValue(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'number') return Number.isFinite(v) ? v.toLocaleString() : String(v)
  return v
}

/** Plain labels for the fact keys the server sends; the keys themselves stay as they are. */
const FACT_LABEL: Readonly<Record<string, string>> = {
  linked: 'Supabase linked',
  set: 'Token set',
  tokens: 'Design tokens',
  deviance: 'Off-system score',
  manifest: 'Recipe file',
  // The server counts every graph_nodes row (pages and components from reports), not routes:
  // "Pages known 2" contradicted "0 routes" on User stories (2026-11-18).
  graphNodes: 'Graph nodes',
  inventory: 'inventory.yaml',
  validationErrors: 'File errors',
  gates: 'Checks that ran',
  cadenceDays: 'Expected every (days)',
  bundleKb: 'Web bundle (KB)',
  branch: 'Branch',
  conclusion: 'Last result',
  releases: 'Releases',
  latestRelease: 'Latest release',
  versionsSeen: 'App versions seen',
  required: 'Required',
  missing: 'Missing',
  connected: 'Connected',
}

/** A fact key as a label: the plain label when there is one, else the humanised key. */
export function factLabel(key: string): string {
  return Object.prototype.hasOwnProperty.call(FACT_LABEL, key) ? FACT_LABEL[key] : humanizeKey(key)
}

/** `camelCase` / `snake_case` key → "Camel case". */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return spaced.length > 0 ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key
}

/** How a server-supplied link target may render: in-app route, external https, or plain text. */
export function classifyLinkTarget(to: string): 'internal' | 'external' | 'text' {
  if (to.startsWith('/') && !to.startsWith('//')) return 'internal'
  if (/^https:\/\//i.test(to)) return 'external'
  return 'text'
}
