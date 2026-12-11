/**
 * FILE: apps/admin/src/lib/acceptanceCheck.ts
 * PURPOSE: The bug page's acceptance check (delegated decision D20, 2026-12-09): the shape GET
 *          /v1/admin/projects/:id/reports/:reportId/acceptance-check returns, and the plain words
 *          for each state. A check made from the report counts as proof that the fix works only
 *          when it failed before the fix went live and passes after. Pure, for tests.
 *          The states mirror packages/server/supabase/functions/_shared/acceptance-check.ts.
 */

export type AcceptanceState =
  | 'needs_approval'
  | 'not_in_cloud'
  | 'waiting_first'
  | 'cannot_run'
  | 'caught_bug'
  | 'passed_first'
  | 'too_late'
  | 'waiting_after'
  | 'confirmed'
  | 'failing_after'

export type AcceptanceMode = 'off' | 'review' | 'auto'

export interface AcceptanceCheckView {
  id: string
  name: string
  approvalStatus: string
  enabled: boolean
  targetUrl: string | null
  criteria: string[]
  firstResult: { status: 'passed' | 'failed'; at: string; runId: string | null } | null
  lastAfterLive: { status: string | null; finished_at: string | null } | null
  /** When a person approved it; null for a check triage made on its own. Only an approved check counts. */
  approvedAt: string | null
  state: AcceptanceState
}

export interface AcceptanceCheckResponse {
  ready: boolean
  mode: AcceptanceMode
  /** Not a viewer: may make, approve and run the check. */
  canApprove: boolean
  siteAddressSet: boolean
  criteria: string[]
  criteriaFrom: 'reporter' | 'expected' | null
  liveAt: string | null
  check: AcceptanceCheckView | null
}

type Tone = 'ok' | 'bad' | 'wait' | 'void'

/** One line per state: a mark, its tone, and the words. Short sentences (ADR 0084). */
export const ACCEPTANCE_STATE_LINE: Readonly<Record<AcceptanceState, { mark: string; tone: Tone; text: string }>> = {
  needs_approval: { mark: '○', tone: 'wait', text: 'Waiting for a person to approve it. It must fail before the fix goes live to count.' },
  not_in_cloud: { mark: '–', tone: 'void', text: "Runs on a computer only, so it can't confirm the fix in production." },
  waiting_first: { mark: '○', tone: 'wait', text: 'Waiting for its first run. It must fail before the fix goes live to count.' },
  cannot_run: { mark: '!', tone: 'bad', text: "Its runs couldn't finish, so it has no first result yet. See QA Coverage for why." },
  caught_bug: { mark: '✕', tone: 'ok', text: 'Failed before the fix, as it should: it can tell the bug from the fix.' },
  passed_first: { mark: '–', tone: 'void', text: "Passed before the fix, so it can't tell the bug from the fix. It doesn't count." },
  too_late: { mark: '–', tone: 'void', text: "Its first run came after the fix went live, so it can't prove this fix. It still guards against the bug coming back." },
  waiting_after: { mark: '○', tone: 'wait', text: 'Failed before the fix. Waiting for a run since the fix went live.' },
  confirmed: { mark: '✓', tone: 'ok', text: 'Failed before the fix and passes since it went live.' },
  failing_after: { mark: '✕', tone: 'bad', text: 'Failed before the fix and still fails since it went live.' },
}

export const TONE_CLASS: Readonly<Record<Tone, string>> = {
  ok: 'text-ok',
  bad: 'text-danger',
  wait: 'text-warn',
  void: 'text-fg-muted',
}

/** States where "Run now" helps: turned on, and a result is owed. */
export function canRunNow(check: AcceptanceCheckView): boolean {
  return check.enabled && check.approvalStatus === 'approved' && (check.state === 'waiting_first' || check.state === 'cannot_run' || check.state === 'waiting_after' || check.state === 'failing_after')
}

/**
 * The line shown before a check exists; null when there is nothing to offer. `byPerson` false: a
 * check, Sentry or an alarm filed the report, so no reporter wrote its criteria (r8 walk #50: "The
 * reporter wrote one acceptance criterion" on an edge-canary report, "No user · Mushi Mushi check").
 */
export function offerLine(r: AcceptanceCheckResponse, byPerson = true): string | null {
  if (!r.ready || r.check || r.criteria.length === 0) return null
  const count = r.criteria.length === 1 ? 'one acceptance criterion' : `${r.criteria.length} acceptance criteria`
  const what = r.criteriaFrom === 'reporter'
    ? byPerson ? `The reporter wrote ${count}.` : `This report lists ${count}.`
    : byPerson ? 'No acceptance criteria. Mushi Mushi can check what the reporter expected.' : 'No acceptance criteria. Mushi Mushi can check what the report expected.'
  if (!r.siteAddressSet) return `${what} Set your app's web address in Settings to make a check from them.`
  if (r.liveAt) return `${what} The fix is already live, so a check made now can't prove it. It can still guard against the bug coming back.`
  return `${what} A check made from them runs once now. It counts only if it fails before the fix goes live.`
}

/** Shown beside a check no person approved yet (D20: a person must approve it once). */
export const NEEDS_PERSON_LINE = 'Counts once a person approves it.'

/** States a person's approval cannot change: the check can never count (or the state says "approve"). */
const APPROVAL_MOOT: ReadonlySet<AcceptanceState> = new Set(['needs_approval', 'not_in_cloud', 'passed_first', 'too_late'])

/**
 * A check counts toward "fixed in production" only after a person approved it. True when no one
 * has and approving would matter: say "Counts once a person approves it" and offer "Approve".
 * A check waiting in review says so in its own state line ("Approve and run").
 */
export function needsPersonApproval(check: AcceptanceCheckView): boolean {
  return !check.approvedAt && !APPROVAL_MOOT.has(check.state)
}

/** The triage setting's three choices: a short name for the switch, and what each does. */
export const MODE_NAME: Readonly<Record<AcceptanceMode, string>> = { off: 'Off', review: 'Review', auto: 'Auto' }
export const MODE_LABEL: Readonly<Record<AcceptanceMode, string>> = {
  off: 'Only when someone asks on the bug page.',
  review: 'Made at triage for new reports with criteria. Runs once a person approves it.',
  auto: 'Made and run at triage for new reports with criteria. Counts once a person approves it.',
}

/** The GET/PUT /v1/admin/projects/:id/acceptance-checks/settings reply. */
export interface AcceptanceSettingsResponse {
  ready: boolean
  mode: AcceptanceMode
  /** An owner or admin. */
  canChange: boolean
}
