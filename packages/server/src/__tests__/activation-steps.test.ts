/**
 * FILE: packages/server/src/__tests__/activation-steps.test.ts
 * PURPOSE: The A1-A3 activation steps of ADR 0075 §10
 *          (_shared/activation-steps.ts): A1 a diagnosis of your own app (amended
 *          2026-12-08: the canned test reports no longer count), A2
 *          the first report from someone else, A3 the first merged fix; and
 *          the operator's median minutes from sign-up to A1.
 */
import { describe, expect, it } from 'vitest'
import {
  computeActivationSteps,
  isOutsideReport,
  isOwnReport,
  summarizeSignupToA1,
  type StepReportRow,
} from '../../supabase/functions/_shared/activation-steps.ts'
import { summarizeSignupToA1ByGoal } from '../../supabase/functions/_shared/signup-to-a1-load.ts'

const MEMBERS = new Set(['owner-1'])
const T = (m: number) => new Date(Date.UTC(2026, 10, 30, 12, m)).toISOString()

function row(over: Partial<StepReportRow>): StepReportRow {
  return {
    id: 'r',
    created_at: T(0),
    source: 'widget',
    custom_metadata: null,
    url: 'https://app.example.com/checkout',
    reporter_user_id: null,
    has_diagnosis: true,
    ...over,
  }
}

describe('isOwnReport', () => {
  it('counts a hand-filed report about the app', () => {
    expect(isOwnReport(row({ source: 'api', custom_metadata: { source: 'admin_file' } }), MEMBERS)).toBe(true)
  })

  it("counts the person's own answer in the setup, and never as a report from someone else", () => {
    const own = row({ source: 'api', custom_metadata: { source: 'cli_wizard_own' }, url: 'cli://wizard' })
    expect(isOwnReport(own, MEMBERS)).toBe(true)
    expect(isOutsideReport(own, MEMBERS)).toBe(false)
  })

  it('never counts the canned test reports, even sent by a member (ADR 0075 section 10, 2026-12-08)', () => {
    for (const source of ['admin_test_report', 'cli_wizard']) {
      expect(isOwnReport(row({ source: 'api', custom_metadata: { source } }), MEMBERS)).toBe(false)
      expect(isOwnReport(row({ custom_metadata: { source }, reporter_user_id: 'owner-1' }), MEMBERS)).toBe(false)
      expect(isOwnReport(row({ custom_metadata: { source }, url: 'http://localhost:5173/' }), MEMBERS)).toBe(false)
    }
  })

  it('counts a report a member sent, and a widget report from a local dev server', () => {
    expect(isOwnReport(row({ reporter_user_id: 'owner-1' }), MEMBERS)).toBe(true)
    expect(isOwnReport(row({ url: 'http://localhost:5173/settings' }), MEMBERS)).toBe(true)
  })

  it('does not count a deployed end-user report, the sample, or the marketing seed', () => {
    expect(isOwnReport(row({}), MEMBERS)).toBe(false)
    expect(isOwnReport(row({ custom_metadata: { source: 'mushi_sample' }, reporter_user_id: 'owner-1' }), MEMBERS)).toBe(false)
    expect(isOwnReport(row({ custom_metadata: { source: 'mushi-marketing-seed' }, url: 'http://localhost:3000/' }), MEMBERS)).toBe(false)
  })

  it('does not count a Mushi check filed from a local URL', () => {
    expect(isOwnReport(row({ source: 'site_watch', url: 'http://localhost:3000/' }), MEMBERS)).toBe(false)
  })
})

describe('isOutsideReport', () => {
  it('counts a deployed end-user report from a non-member', () => {
    expect(isOutsideReport(row({}), MEMBERS)).toBe(true)
    expect(isOutsideReport(row({ url: null, source: 'sdk' }), MEMBERS)).toBe(true)
  })

  it('does not count a member, a dev server, a fixture, the CLI, the sample or a Mushi check', () => {
    expect(isOutsideReport(row({ reporter_user_id: 'owner-1' }), MEMBERS)).toBe(false)
    expect(isOutsideReport(row({ url: 'http://localhost:5173/' }), MEMBERS)).toBe(false)
    expect(isOutsideReport(row({ custom_metadata: { source: 'admin_test_report' } }), MEMBERS)).toBe(false)
    expect(isOutsideReport(row({ url: 'cli://wizard' }), MEMBERS)).toBe(false)
    expect(isOutsideReport(row({ custom_metadata: { source: 'mushi_sample' } }), MEMBERS)).toBe(false)
    expect(isOutsideReport(row({ source: 'sentry' }), MEMBERS)).toBe(false)
  })
})

describe('computeActivationSteps', () => {
  it('a new account has every step open, A1 next', () => {
    const s = computeActivationSteps({ ownReports: [], outsideReports: [], firstMergedAt: null, memberIds: MEMBERS })
    expect(s).toEqual({
      a1: { done: false, at: null },
      a2: { done: false, at: null },
      a3: { done: false, at: null },
      complete: false,
      next: 'a1',
    })
  })

  it('A1 needs a diagnosis; the earliest qualifying own report wins', () => {
    const own = [
      row({ id: 'late', created_at: T(9), source: 'api', custom_metadata: { source: 'admin_file' } }),
      row({ id: 'undiagnosed', created_at: T(1), source: 'api', custom_metadata: { source: 'admin_file' }, has_diagnosis: false }),
      row({ id: 'canned', created_at: T(2), custom_metadata: { source: 'admin_test_report' }, reporter_user_id: 'owner-1' }),
      row({ id: 'deployed', created_at: T(0) }),
      row({ id: 'early', created_at: T(4), url: 'http://localhost:8081/' }),
    ]
    const s = computeActivationSteps({ ownReports: own, outsideReports: [], firstMergedAt: null, memberIds: MEMBERS })
    expect(s.a1).toEqual({ done: true, at: T(4) })
    expect(s.next).toBe('a2')
  })

  it('A2 does not need a diagnosis; a member report never counts', () => {
    const s = computeActivationSteps({
      ownReports: [],
      outsideReports: [row({ created_at: T(2), reporter_user_id: 'owner-1' }), row({ created_at: T(7), has_diagnosis: false })],
      firstMergedAt: null,
      memberIds: MEMBERS,
    })
    expect(s.a2).toEqual({ done: true, at: T(7) })
    // A1 is still open, so it stays next even though A2 is done.
    expect(s.next).toBe('a1')
  })

  it('all three done is complete with no next step', () => {
    const s = computeActivationSteps({
      ownReports: [row({ source: 'api', custom_metadata: { source: 'admin_file' } })],
      outsideReports: [row({})],
      firstMergedAt: T(30),
      memberIds: MEMBERS,
    })
    expect(s.a3).toEqual({ done: true, at: T(30) })
    expect(s.complete).toBe(true)
    expect(s.next).toBeNull()
  })

  it('A1 is also reached by opening the free check of your own site; the earlier of the two wins', () => {
    const own = [row({ created_at: T(20), url: 'http://localhost:5173/' })]
    const byCheck = computeActivationSteps({ ownReports: own, outsideReports: [], firstMergedAt: null, memberIds: MEMBERS, ownCheckViewedAt: T(3) })
    expect(byCheck.a1).toEqual({ done: true, at: T(3) })
    const byReport = computeActivationSteps({ ownReports: own, outsideReports: [], firstMergedAt: null, memberIds: MEMBERS, ownCheckViewedAt: T(40) })
    expect(byReport.a1).toEqual({ done: true, at: T(20) })
    const onlyCanned = computeActivationSteps({
      ownReports: [row({ custom_metadata: { source: 'admin_test_report' }, reporter_user_id: 'owner-1' })],
      outsideReports: [],
      firstMergedAt: null,
      memberIds: MEMBERS,
      ownCheckViewedAt: null,
    })
    expect(onlyCanned.a1).toEqual({ done: false, at: null })
  })
})

describe('summarizeSignupToA1', () => {
  it('median over the accounts that reached A1, with the window counts', () => {
    expect(
      summarizeSignupToA1([
        { signedUpAt: T(0), a1At: T(4) },
        { signedUpAt: T(0), a1At: T(10) },
        { signedUpAt: T(0), a1At: T(30) },
        { signedUpAt: T(0), a1At: null },
      ]),
    ).toEqual({ accounts: 4, reachedA1: 3, medianMinutes: 10 })
  })

  it('an even count averages the middle two; a clock skew below 0 counts as 0', () => {
    expect(summarizeSignupToA1([{ signedUpAt: T(5), a1At: T(0) }, { signedUpAt: T(0), a1At: T(3) }]).medianMinutes).toBe(1.5)
  })

  it('no account reached A1: median is null', () => {
    expect(summarizeSignupToA1([{ signedUpAt: T(0), a1At: null }])).toEqual({ accounts: 1, reachedA1: 0, medianMinutes: null })
    expect(summarizeSignupToA1([])).toEqual({ accounts: 0, reachedA1: 0, medianMinutes: null })
  })
})

// ADR 0128 decision 8: the headline median per starting point, 'none' for accounts that never picked one.
describe('summarizeSignupToA1ByGoal', () => {
  it('one median per goal that has accounts, in goal order, none last', () => {
    expect(
      summarizeSignupToA1ByGoal([
        { signedUpAt: T(0), a1At: T(4), goal: 'agent' },
        { signedUpAt: T(0), a1At: T(8), goal: 'agent' },
        { signedUpAt: T(0), a1At: null, goal: 'pr_check' },
        { signedUpAt: T(0), a1At: T(20) },
        { signedUpAt: T(0), a1At: T(2), goal: 'web' },
      ]),
    ).toEqual([
      { goal: 'web', accounts: 1, reachedA1: 1, medianMinutes: 2 },
      { goal: 'pr_check', accounts: 1, reachedA1: 0, medianMinutes: null },
      { goal: 'agent', accounts: 2, reachedA1: 2, medianMinutes: 6 },
      { goal: 'none', accounts: 1, reachedA1: 1, medianMinutes: 20 },
    ])
    expect(summarizeSignupToA1ByGoal([])).toEqual([])
  })
})
