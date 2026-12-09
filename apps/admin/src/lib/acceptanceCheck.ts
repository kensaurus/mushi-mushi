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
  state: AcceptanceState
}

export interface AcceptanceCheckResponse {
  ready: boolean
  mode: AcceptanceMode
  siteAddressSet: boolean
  criteria: string[]
  criteriaFrom: 'reporter' | 'expected' | null
  liveAt: string | null
  check: AcceptanceCheckView | null
}

type Tone = 'ok' | 'bad' | 'wait' | 'void'

/** One line per state: a mark, its tone, and the words. Short sentences (ADR 0084). */
export const ACCEPTANCE_STATE_LINE: Readonly<Record<AcceptanceState, { mark: string; tone: Tone; text: string }>> = {
  needs_approval: { mark: '○', tone: 'wait', text: 'Waiting for approval. Approve it before the fix goes live: it must fail first to count.' },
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

/** States where "Run now" helps: approved, and a result is owed. */
export function canRunNow(check: AcceptanceCheckView): boolean {
  return check.enabled && check.approvalStatus === 'approved' && (check.state === 'waiting_first' || check.state === 'cannot_run' || check.state === 'waiting_after' || check.state === 'failing_after')
}

/** The line shown before a check exists; null when there is nothing to offer. */
export function offerLine(r: AcceptanceCheckResponse): string | null {
  if (!r.ready || r.check || r.criteria.length === 0) return null
  const what = r.criteriaFrom === 'reporter'
    ? `The reporter wrote ${r.criteria.length === 1 ? 'one acceptance criterion' : `${r.criteria.length} acceptance criteria`}.`
    : 'No acceptance criteria. Mushi Mushi can check what the reporter expected.'
  if (!r.siteAddressSet) return `${what} Set your app's web address in Settings to make a check from them.`
  if (r.liveAt) return `${what} The fix is already live, so a check made now can't prove it. It can still guard against the bug coming back.`
  return `${what} A check made from them runs once now. It counts only if it fails before the fix goes live.`
}

export const MODE_LABEL: Readonly<Record<AcceptanceMode, string>> = {
  off: 'Only when I ask',
  review: 'For new reports with criteria, after I approve',
  auto: 'For new reports with criteria, at once',
}
