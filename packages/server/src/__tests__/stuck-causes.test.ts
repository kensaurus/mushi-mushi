/**
 * FILE: packages/server/src/__tests__/stuck-causes.test.ts
 * PURPOSE: Why a waiting bug waits (stuck-causes.ts), and what an expiry may
 *          set aside: only work Mushi gave up on expires on its own, and only
 *          after 30 days with no fix run; an agent's answer never expires;
 *          Undo restores the status it had.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EXPIRED_CLOSED_REASON,
  hookCheckNames,
  isStale,
  planExpiry,
  unexpireTarget,
  withTakenBack,
  waitingCause,
  type ReportHistory,
  reportHistoryOf,
  stoppedTrying,
} from '../../supabase/functions/_shared/stuck-causes.ts'
import type { TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { CLOSED_REASONS, closedReasonAllowed, silentClosedReason } from '../../supabase/functions/_shared/report-close-reasons.ts'

const NOW = new Date('2026-12-01T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

const h = (over: Partial<ReportHistory['newest']> = {}, prs = 0): ReportHistory => ({
  prs,
  newest: {
    id: 'a1',
    status: 'failed',
    pr_url: null,
    pr_state: null,
    merged_at: null,
    failure_category: null,
    error: null,
    created_at: daysAgo(40),
    completed_at: daysAgo(40),
    ...over,
  },
})

describe('waitingCause', () => {
  it('names each cause the live data showed', () => {
    expect(waitingCause(undefined)).toBe('never_tried')
    expect(waitingCause(h({ status: 'completed', pr_url: 'u', pr_state: 'closed' }, 3))).toBe('parked')
    expect(waitingCause(h({ status: 'completed', pr_url: 'u', pr_state: 'closed' }, 1))).toBe('pr_closed')
    expect(waitingCause(h({ error: 'mushi work: git commit failed: hook steps failed: readme-counts. drift' }))).toBe('repo_check')
    expect(waitingCause(h({ error: 'mushi work: git push failed: […] Secret scan (commit) failed' }))).toBe('repo_check')
    expect(waitingCause(h({ error: "Local agent finished without a change: ActionRequiredError: Increase limits for faster responses You're out of usage." }))).toBe('agent_usage')
    expect(waitingCause(h({ error: 'Reaped: the local agent run (mushi work) sent no result within 90 min; its process stopped. Safe to run again.' }))).toBe('run_stopped')
    expect(waitingCause(h({ error: 'mushi work: git status failed: fatal: index file open failed: Input/output error' }))).toBe('run_stopped')
    expect(waitingCause(h({ failure_category: 'needs_human', error: 'Agent says this needs a person' }))).toBe('verdict')
    expect(waitingCause(h({ failure_category: 'cursor_api_error', error: 'boom' }))).toBe('run_failed')
  })

  it('a live or merged fix is not waiting', () => {
    expect(waitingCause(h({ status: 'pending' }))).toBe('none')
    expect(waitingCause(h({ status: 'completed', pr_url: 'u', pr_state: 'open' }))).toBe('none')
    expect(waitingCause(h({ status: 'completed', pr_url: 'u', pr_state: 'merged', merged_at: daysAgo(2) }))).toBe('none')
  })
})

// Lead agent on the owner's behalf, 2027-01-01: when Mushi has stopped trying, the next step is a person's.
describe('stoppedTrying', () => {
  const closed = (n: number, days: number, over: Partial<TruthAttempt> = {}): TruthAttempt => ({ id: `a${n}`, report_id: 'r1', status: 'completed', pr_url: 'u', pr_state: 'closed', created_at: daysAgo(days), ...over })
  const stopped = (attempts: TruthAttempt[], over: { queued?: boolean; reopenedAt?: string } = {}) =>
    stoppedTrying(reportHistoryOf(attempts, { status: 'classified', reopened_at: over.reopenedAt }), { now: NOW, queued: over.queued })

  it('once its tries are used up, or three days after a closed one with no new try', () => {
    expect(stopped([closed(1, 3), closed(2, 0.5)])).toBe(true)
    expect(stopped([closed(1, 4)])).toBe(true)
    expect(stopped([closed(1, 2)])).toBe(false)
  })

  it('the three days start when the pull request was closed, not when it was written', () => {
    expect(stopped([closed(1, 9, { completed_at: daysAgo(9), auto_decide_checked_at: daysAgo(1) })])).toBe(false)
    expect(stopped([closed(1, 9, { completed_at: daysAgo(9), auto_decide_checked_at: daysAgo(4) })])).toBe(true)
  })

  it('a bug that came back gets new tries: the old ones do not count', () => {
    const before = [closed(1, 30), closed(2, 25)]
    expect(stopped(before, { reopenedAt: daysAgo(1) })).toBe(false)
    expect(stopped([...before, closed(3, 0.5)], { reopenedAt: daysAgo(1) })).toBe(false)
    expect(stopped([...before, closed(3, 0.8), closed(4, 0.5)], { reopenedAt: daysAgo(1) })).toBe(true)
  })

  it('not while another try is coming or running, when a fix shipped, or before anybody tried', () => {
    const two = [closed(1, 9), closed(2, 8)]
    expect(stopped(two, { queued: true })).toBe(false)
    expect(stopped([...two, closed(3, 7, { shipped_at: daysAgo(6) })])).toBe(false)
    expect(stopped([...two, closed(3, 0, { status: 'running', pr_url: null, pr_state: null })])).toBe(false)
    expect(stopped([])).toBe(false)
  })
})

describe('hookCheckNames', () => {
  it('reads the failed hook steps, the U9 example among them', () => {
    expect(hookCheckNames('mushi work: git commit failed: hook steps failed: readme-counts. README says 12, found 13')).toEqual(['readme-counts'])
    expect(hookCheckNames('git push failed: hook steps failed: test, knip. test: FAIL a.test.ts')).toEqual(['test', 'knip'])
    expect(hookCheckNames('git commit failed: […] public-shell-isolation public root')).toEqual([])
    expect(hookCheckNames(null)).toEqual([])
  })
})

describe('planExpiry', () => {
  const row = (id: string, status = 'triaged') => ({ id, project_id: 'p1', status, created_at: daysAgo(60), custom_metadata: { keep: 1 } })

  it('on its own: only what Mushi gave up on, and only after 30 days with no fix run', () => {
    const history = new Map<string, ReportHistory>([
      ['parked-old', h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(35) }, 3)],
      ['parked-new', h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(10) }, 3)],
      ['hook', h({ error: 'git commit failed: hook steps failed: lint.' })],
      ['verdict', h({ failure_category: 'already_fixed' })],
    ])
    const plan = planExpiry(['parked-old', 'parked-new', 'hook', 'verdict'].map((id) => row(id)), history, { now: NOW, by: 'auto', auto: true })
    expect(plan.expire.map((e) => e.id)).toEqual(['parked-old'])
    expect(plan.expire[0]!.meta).toEqual({ keep: 1, expired: { at: NOW.toISOString(), from_status: 'triaged', cause: 'parked', by: 'auto' } })
    expect(Object.fromEntries(plan.refused.map((r) => [r.id, r.message]))).toEqual({
      'parked-new': 'It moved in the last 30 days.',
      hook: 'Only work Mushi Mushi gave up on expires on its own.',
      verdict: 'The coding agent answered this one: close it with that answer instead.',
    })
  })

  it('by hand: any waiting cause but an answer, never a report in a worker lane or no longer waiting', () => {
    const history = new Map<string, ReportHistory>([
      ['hook', h({ error: 'git commit failed: hook steps failed: lint.', completed_at: daysAgo(1) })],
      ['live', h({ status: 'running' })],
    ])
    const plan = planExpiry([row('hook'), row('never'), row('live'), row('queued'), row('fixed', 'fixed')], history, { now: NOW, by: 'u1', auto: false, queued: new Set(['queued']) })
    expect(plan.expire.map((e) => e.id)).toEqual(['hook', 'never'])
    expect(plan.refused.map((r) => r.id)).toEqual(['live', 'queued', 'fixed'])
  })

  // 2026-12-22: five end users' ideas (04c5f375, 18beea34, 597ac4d4, 682360b3, 3cda4089) were closed
  // by the timer and nobody ever said yes or no.
  it('an idea is never expired, by the timer or by hand: a person decides it', () => {
    const gaveUp = h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(35) }, 3)
    const rows = [{ ...row('card'), user_intent: 'Feature request' }, { ...row('api'), user_category: 'feature' }, { ...row('bug'), user_category: 'bug' }]
    const history = new Map(rows.map((r) => [r.id, gaveUp]))
    for (const auto of [true, false]) {
      const plan = planExpiry(rows, history, { now: NOW, by: 'x', auto })
      expect(plan.expire.map((e) => e.id)).toEqual(['bug'])
      expect(plan.refused.map((r) => r.message)).toEqual(Array(2).fill('It is an idea: say yes with a fix, or close it with a reason.'))
    }
  })

  // 2026-12-30: 183 of 193 expiries came from one press of "Set them aside", people's reports among them.
  it('a report an end user wrote is never expired, by the timer or by hand; an agent\'s or a check\'s still is', () => {
    const gaveUp = h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(35) }, 3)
    const rows = [
      { ...row('person'), reporter_kind: 'end_user', source: 'widget' },
      // No stored kind: close-notice.ts's rule reads it from where the report came from.
      { ...row('unlabelled'), source: 'widget' },
      { ...row('agent'), reporter_kind: 'agent', source: 'fresh_eyes' },
      { ...row('test'), source: 'widget', custom_metadata: { source: 'admin_test_report' } },
    ]
    const history = new Map(rows.map((r) => [r.id, gaveUp]))
    for (const auto of [true, false]) {
      const plan = planExpiry(rows, history, { now: NOW, by: 'x', auto })
      expect(plan.expire.map((e) => e.id)).toEqual(['agent', 'test'])
      expect(plan.refused).toEqual(['person', 'unlabelled'].map((id) => ({ id, message: 'A person wrote this: answer it, or close it with a reason.' })))
    }
  })

  // Setting a closed report back to triaged stamped nothing the timer reads, so the next tick closed it again.
  it('a closed report taken back starts its 30 days again', () => {
    const gaveUp = h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(35) }, 3)
    const back = (at: string) => ({ ...row('r'), custom_metadata: withTakenBack({ keep: 1 }, 'dismissed', 'triaged', new Date(at))! })
    const plan = (at: string) => planExpiry([back(at)], new Map([['r', gaveUp]]), { now: NOW, by: 'auto', auto: true })
    expect(plan(daysAgo(0)).refused[0]!.message).toBe('It moved in the last 30 days.')
    expect(plan(daysAgo(31)).expire).toHaveLength(1)
    expect(withTakenBack({ keep: 1 }, 'dismissed', 'fixed', NOW)).toEqual({ keep: 1, taken_back_at: NOW.toISOString() })
    for (const [before, after] of [['triaged', 'classified'], ['dismissed', 'dismissed'], ['dismissed', undefined], [null, 'triaged']] as const) expect(withTakenBack({}, before, after, NOW)).toBeUndefined()
  })

  it('isStale reads the newest fix run, else the report', () => {
    expect(isStale(undefined, daysAgo(31), NOW)).toBe(true)
    expect(isStale(undefined, daysAgo(29), NOW)).toBe(false)
    expect(isStale(h({ completed_at: daysAgo(2) }), daysAgo(90), NOW)).toBe(false)
  })

  // Live 2026-12-19: three reports reopened after a code review were set aside 29 minutes later,
  // because their last fix run was weeks old.
  it('a reopen counts as progress: a report reopened today never expires on its own', () => {
    expect(isStale(h({ completed_at: daysAgo(35) }), daysAgo(60), NOW, daysAgo(0))).toBe(false)
    expect(isStale(h({ completed_at: daysAgo(35) }), daysAgo(60), NOW, daysAgo(31))).toBe(true)
    expect(isStale(undefined, daysAgo(60), NOW, null)).toBe(true)
    const history = new Map<string, ReportHistory>([['reopened', h({ status: 'completed', pr_url: 'u', pr_state: 'closed', completed_at: daysAgo(35) }, 3)]])
    const plan = planExpiry([{ ...row('reopened', 'reopened'), reopened_at: daysAgo(0) }], history, { now: NOW, by: 'auto', auto: true })
    expect(plan.expire).toEqual([])
    expect(plan.refused[0]!.message).toBe('It moved in the last 30 days.')
  })
})

describe('unexpireTarget', () => {
  it('restores the status the expiry kept and forgets the expiry', () => {
    const t = unexpireTarget({ id: 'r', project_id: 'p', status: 'dismissed', created_at: daysAgo(60), closed_reason: EXPIRED_CLOSED_REASON, custom_metadata: { keep: 1, expired: { at: 'x', from_status: 'reopened', cause: 'parked', by: 'auto' } } }, NOW)
    expect(t).toEqual({ ok: true, status: 'reopened', meta: { keep: 1, taken_back_at: NOW.toISOString(), expired_undone: { at: 'x', cause: 'parked' } } })
  })

  it('never touches a report closed any other way', () => {
    expect(unexpireTarget({ id: 'r', project_id: 'p', status: 'dismissed', created_at: daysAgo(60), closed_reason: 'wont_fix', custom_metadata: null }, NOW).ok).toBe(false)
    expect(unexpireTarget({ id: 'r', project_id: 'p', status: 'triaged', created_at: daysAgo(60), closed_reason: null, custom_metadata: null }, NOW).ok).toBe(false)
  })
})

describe('20261201180000_pipeline_stuck_causes migration', () => {
  const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261201180000_pipeline_stuck_causes.sql'), 'utf8')

  it('appends the expiry close reason without dropping any reason already live', () => {
    expect(sql).toContain(`v_add  text[] := ARRAY['${EXPIRED_CLOSED_REASON}']`)
    expect(sql).toMatch(/IF v_add <@ v_vals THEN\s+RETURN;/)
    expect(sql).toContain('unnest(v_vals || v_add)')
  })

  it('the reaper ends attempts that never left pending after 24 h, and still waits on a live dispatch job', () => {
    const stuck = sql.slice(sql.indexOf('WITH stuck AS'), sql.indexOf('FOR UPDATE OF fa SKIP LOCKED'))
    expect(stuck).toMatch(/fa\.status = 'pending' AND fa\.created_at < now\(\) - interval '24 hours'/)
    expect(stuck).toMatch(/fa\.status IN \('running', 'queued'\)/)
    expect(stuck).toMatch(/j\.id IS NULL OR j\.status NOT IN \('queued', 'running'\)/)
    expect(sql).toContain('Reaped: this fix never started')
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.fix_attempts_stuck_reaper\(\) FROM PUBLIC, anon, authenticated;/)
  })

  // P1-E (2026-12-09): an expiry tells an end user's reporter (close-notice.ts); it was silent.
  it('the expiry reason tells the reporter, and only an expiry may set it', () => {
    expect(CLOSED_REASONS.has(EXPIRED_CLOSED_REASON)).toBe(true)
    expect(silentClosedReason(EXPIRED_CLOSED_REASON)).toBe(false)
    expect(closedReasonAllowed(EXPIRED_CLOSED_REASON, 'sdk')).toBe(false)
  })
})
