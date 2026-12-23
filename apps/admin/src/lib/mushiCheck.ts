/**
 * FILE: apps/admin/src/lib/mushiCheck.ts
 * PURPOSE: "Mushi check" on every pull request (ADR 0116) in the console: the
 *          check of a PR's head (Pass / Hold / Not checked, overridden or not),
 *          the app's setting (Block / Report only / Off, a screens floor), what
 *          the check still needs on each repo, and the actions: Check again,
 *          Check this pull request now, Override with a reason.
 *          One vocabulary, the console's status words: OK, Needs you, Not
 *          checked, Running. A held commit is "Needs you" (red in block mode);
 *          one an owner let through is OK, with who and why. The settings
 *          sentences follow the mode: Report only shows the result and blocks
 *          nothing; Block stops a merge in the console, and on GitHub only
 *          where the check is required.
 */

import { apiFetch } from './supabase'

type MushiCheckOutcome = 'pass' | 'hold' | 'not_checked'
export type MushiCheckMode = 'off' | 'warn' | 'block'

interface MushiCheckItem {
  id: 'screens' | 'design_rules' | 'comprehension' | 'destructive' | 'ci_config' | 'facts' | 'folded_fixes' | 'policies' | 'migrations' | 'tests' | 'guards' | 'api_contract'
  status: 'pass' | 'fail' | 'not_checked' | 'not_needed'
  label: string
  detail: string
  /**
   * Never stops a merge. On a Not checked: the side-by-side look timed out (ADR 0122). On a fail:
   * a finding of a rule still being measured (release flag pr_check_rules_advisory): a Note,
   * shown and counted, never a hold.
   */
  advisory?: boolean
  hits?: Array<{ rule: string; file: string; line: number; message: string }>
  /** Changed content facts, before and after (ADR 0116). */
  facts?: Array<{ file: string; line: number; before: string; after: string }>
  /** `renamed`: the links that only got new words, in one sentence (ADR 0152). A note, never a hold. */
  evidence?: { renamed?: string }
}

/** The check of one PR head, as GET /pull-requests and GET /pr-checks send it. */
export interface MushiCheckView {
  id: string
  headSha: string
  /** The PR got a newer commit: this check is of an older head. */
  stale: boolean
  status: 'running' | 'waiting' | 'done'
  outcome: MushiCheckOutcome
  reasons: string[]
  checks: MushiCheckItem[]
  /** Why GitHub did not get the check (the App lacks Checks: write); null when it did. */
  postError: string | null
  override: { reason: string; at: string } | null
  checkedAt: string
  /** A picture of at least one side is stored. Absent from older servers. */
  hasScreens?: boolean
}

/** One side of a page: its picture (a link that stops working after 15 minutes), or why there is none. */
export type CheckScreenSide = { url: string } | { missing: 'not_captured' | 'not_stored' }

export interface CheckScreen {
  path: string
  before: CheckScreenSide
  after: CheckScreenSide
  worse: boolean
  /** What got worse; absent when it did not, or an older check kept no reason. */
  worseWhy?: string
  /** The reason code (qualityGate.ts notComparedWords); null when it was compared. */
  notCompared: string | null
}

interface MushiCheckRecent extends MushiCheckView {
  repo: string
  prNumber: number
  title: string | null
  author: string | null
  overrideBy: string | null
}

interface MushiCheckSetup {
  repos: Array<{ repo: string; app: boolean; canPostChecks: boolean; required: boolean | null; rulesUrl: string | null; branch: string | null }>
  serveCommand: boolean
  branchWorker: boolean
  /** An API spec check (mcp-ci spec-drift) posted a result in the last 30 days; null when not read. Release 8. */
  apiSpec?: boolean | null
}

export interface MushiCheckList {
  mode: MushiCheckMode
  floor: number
  scoreDrop: number
  checkName: string
  checks: MushiCheckRecent[]
  setup: MushiCheckSetup | null
  /**
   * How often screens / policies were really checked over the recent checks (ADR 0116 Block
   * promotion). unconfigured = Not checked because of app setup (no serve command, no Security
   * scan); notCompared = any other Not checked. Absent from older servers.
   */
  screensCoverage?: { touched: number; compared: number; unconfigured: number; notCompared: number }
  policiesCoverage?: { touched: number; compared: number; unconfigured: number; notCompared: number }
}

/** Where an app's serve command is set (Fixes → All attempts → Merge queue → Quality gate). */
export const SERVE_COMMAND_HREF = '/fixes?view=attempts#quality-gate'

/** Where an app's Security scan runs (the policies item reads its findings). */
export const SECURITY_SCAN_HREF = '/security'

/**
 * The policies gap, like the screens one (lead decision 2, 2026-12-06): "Policies checked on 9 of
 * 14 pull requests that changed code they cover; 4 not checked because no Security scan has run;
 * 1 not checked for other reasons." Null when absent or nothing was touched. Never an OK.
 */
export function policiesCoverageLine(c: MushiCheckList['policiesCoverage']): { text: string; unconfigured: boolean } | null {
  if (!c || c.touched <= 0) return null
  const prs = (n: number) => `${n} pull request${n === 1 ? '' : 's'}`
  const parts = [`Policies checked on ${c.compared} of ${prs(c.touched)} they apply to`]
  if (c.unconfigured > 0) parts.push(`${c.unconfigured} not checked because no Security scan has run`)
  if (c.notCompared > 0) parts.push(`${c.notCompared} not checked for other reasons`)
  return { text: `${parts.join('; ')}.`, unconfigured: c.unconfigured > 0 }
}

/**
 * The screens gap, per app, so it cannot hide (ADR 0116 Block promotion, lead 2026-12-06):
 * "Screens compared on 12 of 20 pull requests that changed a screen; 6 not compared because no
 * serve command is set; 2 not compared for other reasons." Null when the server does not send
 * it (older servers) or no pull request changed a screen: never "0 of 0". Never an OK.
 */
export function screensCoverageLine(c: MushiCheckList['screensCoverage']): { text: string; unconfigured: boolean } | null {
  if (!c || c.touched <= 0) return null
  const prs = (n: number) => `${n} pull request${n === 1 ? '' : 's'}`
  const parts = [`Screens compared on ${c.compared} of ${prs(c.touched)} that changed a screen`]
  if (c.unconfigured > 0) parts.push(`${c.unconfigured} not compared because no serve command is set`)
  if (c.notCompared > 0) parts.push(`${c.notCompared} not compared for other reasons`)
  return { text: `${parts.join('; ')}.`, unconfigured: c.unconfigured > 0 }
}

/** A finished check that found a screen worse or could not settle the screens: looking is the person's next step, and there are pictures to look at. */
export function screensNeedLook(v: Pick<MushiCheckView, 'status' | 'stale' | 'override' | 'checks' | 'hasScreens'>): boolean {
  return v.hasScreens === true && v.status === 'done' && !v.stale && !v.override && v.checks.some((c) => c.id === 'screens' && (c.status === 'not_checked' || c.status === 'fail') && !c.advisory)
}

/** A fail that never holds (pr_check_rules_advisory): the console shows it as a Note. */
export function isMushiCheckNote(c: Pick<MushiCheckItem, 'status' | 'advisory'>): boolean {
  return c.status === 'fail' && c.advisory === true
}

/** The items that really hold: a fail that is not a Note. */
function holdingItems(checks: readonly MushiCheckItem[] | undefined): MushiCheckItem[] {
  return (checks ?? []).filter((c) => c.status === 'fail' && c.advisory !== true)
}

/**
 * Pure: the outcome the console acts on. The server already leaves Notes out of a hold; a hold
 * whose every fail is a Note (an older or mixed server) is a pass here too, so a Note never
 * stops a merge or turns red.
 */
function effectiveOutcome(v: Pick<MushiCheckView, 'outcome' | 'checks'>): MushiCheckOutcome {
  const fails = (v.checks ?? []).filter((c) => c.status === 'fail')
  if (v.outcome === 'hold' && fails.length > 0 && holdingItems(v.checks).length === 0) return 'pass'
  return v.outcome
}

/** The console's status words (docs/DESIGN-SYSTEM.md "One status language"). */
type MushiCheckWord = 'OK' | 'Needs you' | 'Not checked' | 'Running'

/** Pure: the one word, its tone, and the sentence under it. A hold is red only where it blocks. */
export function mushiCheckState(
  v: Pick<MushiCheckView, 'status' | 'outcome' | 'reasons' | 'override' | 'stale' | 'checks'> & { postError?: string | null },
  mode: MushiCheckMode | null = 'block',
): { word: MushiCheckWord; tone: 'ok' | 'danger' | 'warn' | 'info' | 'neutral'; line: string } {
  if (v.stale) return { word: 'Not checked', tone: 'neutral', line: 'The pull request has a newer commit. Mushi Mushi checks it when GitHub says so, or press Check again.' }
  if (v.override) return { word: 'OK', tone: 'ok', line: `Let through: ${v.override.reason}` }
  const outcome = effectiveOutcome(v)
  if (v.status !== 'done') {
    const screens = v.checks.find((c) => c.id === 'screens')
    return { word: 'Running', tone: 'info', line: screens?.status === 'not_checked' && screens.detail ? screens.detail : 'Mushi Mushi is reading the change.' }
  }
  // GitHub never saw a pass Mushi could not post: on GitHub this commit is not checked (never a silent OK).
  if (outcome === 'pass' && v.postError) return { word: 'Not checked', tone: 'warn', line: "Not checked on GitHub: the app can't post checks yet. Nothing Mushi Mushi checked got worse." }
  // Screens or policies not checked (no serve command, no Security scan: advisory setup gaps) is
  // never an OK, even when every other item passed (ADR 0116 promotion, 2026-12-06): neutral, with its reason.
  const setupGap = v.checks.find((c) => (c.id === 'screens' || c.id === 'policies') && c.status === 'not_checked')
  if (outcome === 'pass' && setupGap) return { word: 'Not checked', tone: 'neutral', line: setupGap.detail || 'Not everything was checked.' }
  // Notes (rules still being measured) never hold, but a head with one is not a plain green OK:
  // neutral, "OK, 2 notes", like GitHub's neutral conclusion.
  const notes = v.checks.filter(isMushiCheckNote)
  if (outcome === 'pass' && notes.length > 0) {
    const n = notes.length === 1 ? '1 note' : `${notes.length} notes`
    return { word: 'OK', tone: 'neutral', line: `${n}, never a hold: ${notes.map((c) => c.label).join('; ')}.` }
  }
  if (outcome === 'pass') return { word: 'OK', tone: 'ok', line: 'Nothing Mushi Mushi checked got worse.' }
  if (outcome === 'hold') return { word: 'Needs you', tone: mode === 'block' ? 'danger' : 'warn', line: `Held: ${v.reasons[0] ?? 'something got worse.'}` }
  return { word: 'Not checked', tone: mode === 'block' && !onlyAdvisoryGaps(v.checks) ? 'warn' : 'neutral', line: v.reasons[0] ?? 'Mushi Mushi could not check this commit.' }
}

/** Every Not checked item is advisory (a side-by-side look that timed out): neutral, never a merge stop. */
function onlyAdvisoryGaps(checks: readonly MushiCheckItem[] | undefined): boolean {
  const gaps = (checks ?? []).filter((c) => c.status === 'not_checked')
  return gaps.length > 0 && gaps.every((c) => c.advisory === true)
}

/** Pure: does this check stop the console's Merge in this mode (ADR 0116)? The words for the row, or null. */
export function mushiCheckBlocker(v: MushiCheckView | undefined, mode: MushiCheckMode | null): string | null {
  if (mode !== 'block' || !v || v.stale || v.override) return null
  if (v.status !== 'done') return 'Mushi check is still running on this commit.'
  if (effectiveOutcome(v) === 'hold') return 'Mushi check holds this commit: fix it, or an owner overrides it with a reason.'
  if (v.outcome === 'not_checked' && onlyAdvisoryGaps(v.checks)) return null
  if (v.outcome === 'not_checked') return 'Mushi check could not check this commit: look yourself, then an owner overrides it with a reason.'
  return null
}

export const MUSHI_CHECK_MODE_META: Record<MushiCheckMode, { word: string; sentence: string }> = {
  block: { word: 'Block', sentence: 'Hold and Not checked stop the merge, on GitHub where the check is required and always in the console. An owner can let one commit through with a reason.' },
  warn: { word: 'Report only', sentence: 'Mushi Mushi checks every pull request and shows the result, but nothing waits for it.' },
  off: { word: 'Off', sentence: 'Pull requests are not checked.' },
}

const CHECKED = 'design rules, easy to understand, destructive actions.'
const DOES_NOT_BLOCK = 'This check does not block the pull request.'
const BLOCKS_IN_CONSOLE = 'blocks the pull request in the console. On GitHub it blocks only where Mushi check is required.'

/**
 * The resting copy on Fixes → Pull requests for the saved mode (ADR 0116).
 * Report only: conclusionFor posts neutral and mushiCheckMergeRefusals returns
 * before a hold, so a drop is shown and blocks nothing. Block: a hold stops
 * Merge in the console, and on GitHub only where the check is required.
 */
export function mushiCheckPolicyText(input: { mode: MushiCheckMode; scoreDrop: number; floor: number }): {
  summary: string
  floorLabel: string
  floorSaved: string
} {
  const { mode, scoreDrop, floor } = input
  if (mode === 'off') return { summary: 'Off: pull requests are not checked.', floorLabel: '', floorSaved: '' }
  const screen = floor > 0 ? `a ${scoreDrop}-point drop or a page falling below ${floor}` : `a ${scoreDrop}-point drop`
  const checked = `Every pull request: screens before and after (${screen}), ${CHECKED}`
  if (mode === 'warn') {
    return {
      summary: `${checked} ${DOES_NOT_BLOCK}`,
      floorLabel: floor > 0 ? `A page falling below this score is shown. ${DOES_NOT_BLOCK}` : `No floor. A score drop is shown. ${DOES_NOT_BLOCK}`,
      floorSaved: floor > 0 ? `Floor: a page falling below ${floor} is shown. ${DOES_NOT_BLOCK}` : `No floor: a score drop is shown. ${DOES_NOT_BLOCK}`,
    }
  }
  return {
    summary: `${checked} This check ${BLOCKS_IN_CONSOLE}`,
    floorLabel: floor > 0 ? `A page falling below this score ${BLOCKS_IN_CONSOLE}` : `No floor. A score drop ${BLOCKS_IN_CONSOLE}`,
    floorSaved: floor > 0 ? `Floor: a page falling below ${floor} ${BLOCKS_IN_CONSOLE}` : `No floor: a score drop ${BLOCKS_IN_CONSOLE}`,
  }
}

export function loadMushiChecks(projectId: string, opts: { setup?: boolean } = {}) {
  return apiFetch<MushiCheckList>(`/v1/admin/projects/${encodeURIComponent(projectId)}/pr-checks${opts.setup ? '?setup=1' : ''}`)
}

/** A check's pages, before and after. */
export function checkScreens(projectId: string, checkId: string) {
  return apiFetch<{ headSha: string; pages: CheckScreen[] }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/pr-checks/${encodeURIComponent(checkId)}/screens`)
}

export function recheckMushiCheck(checkId: string) {
  return apiFetch<{ check: MushiCheckView }>(`/v1/admin/pr-checks/${encodeURIComponent(checkId)}/recheck`, { method: 'POST' })
}

export function overrideMushiCheck(checkId: string, reason: string) {
  return apiFetch<{ check: MushiCheckView }>(`/v1/admin/pr-checks/${encodeURIComponent(checkId)}/override`, { method: 'POST', body: JSON.stringify({ reason }) })
}

export function runMushiCheck(projectId: string, repo: string, number: number) {
  return apiFetch<{ check: MushiCheckView }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/pr-checks/run`, { method: 'POST', body: JSON.stringify({ repo, number }) })
}

export function saveMushiCheckSetting(projectId: string, patch: { prCheckMode?: MushiCheckMode; screensFloor?: number; reason?: string }) {
  return apiFetch<{ policy: { prCheckMode?: MushiCheckMode; screensFloor?: number } | null }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/quality-policy`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}
