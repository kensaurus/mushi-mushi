/**
 * FILE: apps/admin/src/lib/mushiCheck.ts
 * PURPOSE: "Mushi check" on every pull request (ADR 0116) in the console: the
 *          check of a PR's head (Pass / Hold / Not checked, overridden or not),
 *          the app's setting (Block / Report only / Off, a screens floor), what
 *          the check still needs on each repo, and the actions: Check again,
 *          Check this pull request now, Override with a reason.
 *          One vocabulary, the console's status words: OK, Needs you, Not
 *          checked, Running. A held commit is "Needs you" (red in block mode);
 *          one an owner let through is OK, with who and why.
 */

import { apiFetch } from './supabase'

type MushiCheckOutcome = 'pass' | 'hold' | 'not_checked'
export type MushiCheckMode = 'off' | 'warn' | 'block'

interface MushiCheckItem {
  id: 'screens' | 'design_rules' | 'comprehension' | 'destructive' | 'ci_config' | 'facts' | 'folded_fixes' | 'policies' | 'migrations' | 'tests' | 'api_contract'
  status: 'pass' | 'fail' | 'not_checked' | 'not_needed'
  label: string
  detail: string
  /** A Not checked that never stops a merge: the side-by-side look timed out (ADR 0122). */
  advisory?: boolean
  hits?: Array<{ rule: string; file: string; line: number; message: string }>
  /** Changed content facts, before and after (ADR 0116). */
  facts?: Array<{ file: string; line: number; before: string; after: string }>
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

/** The console's status words (docs/DESIGN-SYSTEM.md "One status language"). */
type MushiCheckWord = 'OK' | 'Needs you' | 'Not checked' | 'Running'

/** Pure: the one word, its tone, and the sentence under it. A hold is red only where it blocks. */
export function mushiCheckState(
  v: Pick<MushiCheckView, 'status' | 'outcome' | 'reasons' | 'override' | 'stale' | 'checks'> & { postError?: string | null },
  mode: MushiCheckMode | null = 'block',
): { word: MushiCheckWord; tone: 'ok' | 'danger' | 'warn' | 'info' | 'neutral'; line: string } {
  if (v.stale) return { word: 'Not checked', tone: 'neutral', line: 'The pull request has a newer commit. Mushi checks it when GitHub says so, or press Check again.' }
  if (v.override) return { word: 'OK', tone: 'ok', line: `Let through: ${v.override.reason}` }
  if (v.status !== 'done') {
    const screens = v.checks.find((c) => c.id === 'screens')
    return { word: 'Running', tone: 'info', line: screens?.status === 'not_checked' && screens.detail ? screens.detail : 'Mushi is reading the change.' }
  }
  // GitHub never saw a pass Mushi could not post: on GitHub this commit is not checked (never a silent OK).
  if (v.outcome === 'pass' && v.postError) return { word: 'Not checked', tone: 'warn', line: "Not checked on GitHub: the app can't post checks yet. Nothing Mushi checked got worse." }
  if (v.outcome === 'pass') return { word: 'OK', tone: 'ok', line: 'Nothing Mushi checked got worse.' }
  if (v.outcome === 'hold') return { word: 'Needs you', tone: mode === 'block' ? 'danger' : 'warn', line: `Held: ${v.reasons[0] ?? 'something got worse.'}` }
  return { word: 'Not checked', tone: mode === 'block' && !onlyAdvisoryGaps(v.checks) ? 'warn' : 'neutral', line: v.reasons[0] ?? 'Mushi could not check this commit.' }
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
  if (v.outcome === 'hold') return 'Mushi check holds this commit: fix it, or an owner overrides it with a reason.'
  if (v.outcome === 'not_checked' && onlyAdvisoryGaps(v.checks)) return null
  if (v.outcome === 'not_checked') return 'Mushi check could not check this commit: look yourself, then an owner overrides it with a reason.'
  return null
}

export const MUSHI_CHECK_MODE_META: Record<MushiCheckMode, { word: string; sentence: string }> = {
  block: { word: 'Block', sentence: 'Hold and Not checked stop the merge, on GitHub where the check is required and always in the console. An owner can let one commit through with a reason.' },
  warn: { word: 'Report only', sentence: 'Mushi checks every pull request and shows the result, but nothing waits for it.' },
  off: { word: 'Off', sentence: 'Pull requests are not checked.' },
}

export function loadMushiChecks(projectId: string, opts: { setup?: boolean } = {}) {
  return apiFetch<MushiCheckList>(`/v1/admin/projects/${encodeURIComponent(projectId)}/pr-checks${opts.setup ? '?setup=1' : ''}`)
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
