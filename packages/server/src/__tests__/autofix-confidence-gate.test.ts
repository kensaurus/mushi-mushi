/**
 * The dial and the low-confidence rules for fixes Mushi starts on its own
 * (ADR 0075 §5, §6; _shared/autofix-brakes.ts decideAutomaticFixGate).
 */
import { describe, expect, it } from 'vitest'
import {
  CONFIDENT_DIAGNOSIS_MIN,
  PUBLIC_REPORT_REASON,
  decideAutomaticFixGate,
  fromPublicChannel,
  isFailedFixTry,
  isLowConfidenceReport,
  reportFromPerson,
  selfPickBlock,
} from '../../supabase/functions/_shared/autofix-brakes.ts'

const personReport = { source: null, proactive_trigger: null, confidence: 0.4 }
const surePersonReport = { source: 'widget', proactive_trigger: null, confidence: 0.9 }
const rageTapGuess = { source: 'sentry', proactive_trigger: null, confidence: 0.55 }
const confidentCheck = { source: 'code_audit', confidence: 0.92 }

describe('isLowConfidenceReport (the console Fix button, fixOffer.ts, still leads for a person: a person pressing it decides)', () => {
  it('uses the console number', () => {
    expect(CONFIDENT_DIAGNOSIS_MIN).toBe(0.8)
  })

  // 2026-12-05: anyone can send a widget report, so a person's report gets no pass on the score.
  it('a person-sent report needs the same confidence as any other; only the owner test sample is exempt', () => {
    expect(reportFromPerson(personReport)).toBe(true)
    expect(isLowConfidenceReport(personReport)).toBe(true)
    expect(isLowConfidenceReport({ source: 'widget', confidence: 0.5 })).toBe(true)
    expect(isLowConfidenceReport(surePersonReport)).toBe(false)
    // A rage-click prompt opens the widget; the person sends it, and the score still decides.
    expect(reportFromPerson({ proactive_trigger: 'rage-click', confidence: 0.1 })).toBe(true)
    expect(isLowConfidenceReport({ proactive_trigger: 'rage-click', confidence: 0.1 })).toBe(true)
    // The owner's own test sample.
    expect(isLowConfidenceReport({ source: 'sentry', custom_metadata: { source: 'admin_test_report' }, confidence: 0 })).toBe(false)
  })

  it('a machine guess under the bar is low confidence', () => {
    expect(isLowConfidenceReport(rageTapGuess)).toBe(true)
    expect(isLowConfidenceReport({ proactive_trigger: 'window-error', confidence: 0.79 })).toBe(true)
    expect(isLowConfidenceReport({ proactive_trigger: 'node-uncaught', confidence: 0.5 })).toBe(true)
    // No score at all is not "sure".
    expect(isLowConfidenceReport({ source: 'site_watch', confidence: null })).toBe(true)
  })

  // 2026-12-01: an older audit loop filed findings through the widget (metadata 'audit-loop-…',
  // platform 'audit'). They read as a person's report, so "confident" mode would fix them unasked.
  it('an audit-loop finding filed through the widget is a machine finding, not a person', () => {
    expect(isLowConfidenceReport({ source: 'widget', custom_metadata: { source: 'audit-loop-2026-10-26' }, confidence: 0.5 })).toBe(true)
    expect(isLowConfidenceReport({ source: 'widget', platform: 'audit', confidence: 0.5 })).toBe(true)
    expect(reportFromPerson({ source: 'widget', platform: 'web', confidence: 0.1 })).toBe(true)
    expect(reportFromPerson({ source: 'widget', platform: 'audit', confidence: 0.5 })).toBe(false)
  })

  it('a machine finding at or over the bar is confident; Stage 2 fills an empty column', () => {
    expect(isLowConfidenceReport(confidentCheck)).toBe(false)
    expect(isLowConfidenceReport({ source: 'sentry', confidence: 0.8 })).toBe(false)
    expect(isLowConfidenceReport({ source: 'sentry', confidence: null, stage2_analysis: { confidence: 0.9 } })).toBe(false)
  })
})

describe('isFailedFixTry', () => {
  it('counts a run that failed with a category, and a PR a person closed', () => {
    expect(isFailedFixTry({ status: 'failed', failure_category: 'validation_rejected', error: 'review_failed: …' })).toBe(true)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'needs_human' })).toBe(true)
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed' })).toBe(true)
    // Its own PR closed, its change shipped inside a batch PR (2026-12-05): not a failed try.
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed', shipped_at: '2026-12-04T08:11:59Z' })).toBe(false)
  })

  it('does not count a budget skip, a busy provider, an out-of-usage key, or a merged PR', () => {
    // The budget skip writes status failed with no category.
    expect(isFailedFixTry({ status: 'failed', failure_category: null, error: 'Daily auto-fix dispatch quota reached (5/5).' })).toBe(false)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'llm_rate_limit' })).toBe(false)
    expect(isFailedFixTry({ status: 'failed', failure_category: 'cursor_api_error', error: "Cursor: You're out of usage" })).toBe(false)
    expect(isFailedFixTry({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'closed', merged_at: '2026-11-01' })).toBe(false)
    expect(isFailedFixTry({ status: 'running' })).toBe(false)
  })
})

describe('decideAutomaticFixGate', () => {
  it('Diagnose only and "when I ask" never start a fix on their own', () => {
    for (const mode of ['diagnose_only', 'on_request'] as const) {
      expect(decideAutomaticFixGate({ mode, report: personReport, attempts: [] })).toMatchObject({ allowed: false, brake: 'autonomy' })
    }
  })

  it('"confident" starts on a confident person report and a confident finding', () => {
    expect(decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts: [] })).toEqual({ allowed: true })
    expect(decideAutomaticFixGate({ mode: 'confident', report: confidentCheck, attempts: [] })).toEqual({ allowed: true })
  })

  it('"confident" does not start on an anonymous widget report Mushi is unsure of', () => {
    const v = decideAutomaticFixGate({ mode: 'confident', report: { source: 'widget', confidence: 0.5 }, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'low_confidence' })
    // ADR 0133: the gate reads the model's own number; the words never show it.
    if (!v.allowed) expect(v.reason).toBe('Skipped: a person reported it, but Mushi is not sure of the cause, so Mushi drafts a fix only when you ask.')
  })

  it('a content claim (a price, a translation…) is never started on its own, in any position, however sure', () => {
    const price = { source: 'widget', confidence: 0.99, summary: 'Plus price is wrong', description: 'The price of Plus is wrong, it should be 500 yen.' }
    const labelled = { source: 'widget', confidence: 0.95, summary: 'Lesson 3 wording', stage2_analysis: { contentClaim: 'translation' } }
    for (const mode of ['confident'] as const) {
      const v = decideAutomaticFixGate({ mode, report: price, attempts: [] })
      expect(v).toMatchObject({ allowed: false, brake: 'content_claim' })
      if (!v.allowed) expect(v.reason).toContain('a price is wrong')
      expect(decideAutomaticFixGate({ mode, report: labelled, attempts: [] })).toMatchObject({ allowed: false, brake: 'content_claim' })
    }
    for (const mode of ['diagnose_only', 'on_request'] as const) {
      expect(decideAutomaticFixGate({ mode, report: price, attempts: [] }).allowed).toBe(false)
    }
    // Stage 2 saying "none" and code words keep a real bug fixable.
    const bug = { source: 'widget', confidence: 0.95, summary: 'Checkout button does nothing', stage2_analysis: { contentClaim: 'none' } }
    expect(decideAutomaticFixGate({ mode: 'confident', report: bug, attempts: [] })).toEqual({ allowed: true })
  })

  it('"confident" does not start on a machine guess', () => {
    const v = decideAutomaticFixGate({ mode: 'confident', report: rageTapGuess, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'low_confidence' })
    if (!v.allowed) expect(v.reason).not.toMatch(/\d+%/)
  })

  it('after one failed try on a machine guess it stops and asks a person', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    const v = decideAutomaticFixGate({ mode: 'confident', report: rageTapGuess, attempts: failed })
    expect(v).toMatchObject({ allowed: false, brake: 'needs_you' })
    if (!v.allowed) expect(v.reason).toMatch(/^Needs you:/)
  })

  it('a security finding a person set for later is not fixed on its own before its day (ADR 0095)', () => {
    const later = { source: 'security_check', confidence: 1, custom_metadata: { security_check: { later: { until: '2027-01-15', reason: 'after adoption' } } } }
    const v = decideAutomaticFixGate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-14T23:00:00Z') })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('until 2027-01-15')
    expect(decideAutomaticFixGate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-15T00:00:00Z') })).toEqual({ allowed: true })
  })

  it("a 'made outside your migrations' finding is never fixed on its own: keep or remove is the person's call (ADR 0095)", () => {
    const drift = { source: 'security_check', confidence: 1, custom_metadata: { security_check: { person_only: true } } }
    const v = decideAutomaticFixGate({ mode: 'confident', report: drift, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('Choose on Security, then Fix it')
    // Even after a choice: the person starts that fix.
    const chosen = { ...drift, custom_metadata: { security_check: { person_only: true, remove: { objects: ['public.execute_sql'] } } } }
    expect(decideAutomaticFixGate({ mode: 'confident', report: chosen, attempts: [] }).allowed).toBe(false)
  })

  it('a failed try on a confident bug does not stop the retry (the other brakes still apply)', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    expect(decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts: failed })).toEqual({ allowed: true })
  })
})

// ADR 0075 amendment (2026-12-06), release flag public_reports_wait (ADR 0122).
describe('public reports wait for the team', () => {
  it('with the flag, a sure widget or SDK report waits, the console test sample too; a check and Sentry do not', () => {
    const wait = (report: Record<string, unknown>) => decideAutomaticFixGate({ mode: 'confident', report, attempts: [], publicReportsWait: true })
    expect(wait(surePersonReport)).toMatchObject({ allowed: false, brake: 'public_report', reason: PUBLIC_REPORT_REASON })
    expect(wait({ source: 'sdk', confidence: 0.95 })).toMatchObject({ allowed: false, brake: 'public_report' })
    expect(wait({ source: null, confidence: 0.95 })).toMatchObject({ allowed: false, brake: 'public_report' })
    expect(wait(confidentCheck)).toEqual({ allowed: true })
    expect(wait({ source: 'sentry', confidence: 0.95 })).toEqual({ allowed: true })
    expect(wait({ source: 'widget', confidence: 0.95, custom_metadata: { source: 'admin_test_report' } })).toMatchObject({ allowed: false, brake: 'public_report' })
  })

  it('without the flag, nothing changes', () => {
    expect(decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts: [] })).toEqual({ allowed: true })
    expect(selfPickBlock(surePersonReport)).toBeNull()
  })

  it('a lane or the Cursor plugin leaves a public report for the team too', () => {
    expect(selfPickBlock(surePersonReport, { publicReportsWait: true })).toBe(PUBLIC_REPORT_REASON)
    expect(selfPickBlock(confidentCheck, { publicReportsWait: true })).toBeNull()
    expect(fromPublicChannel({ source: 'api' })).toBe(false)
  })
})

// r7.2 (2026-12-06): the same "needs a person" answer came back every week, 6 to 9 runs per report.
describe('the same no-PR answer twice in a row', () => {
  const said = (category: string, at: string, error = 'Agent needs a person: only the owner can do this.') => ({ status: 'failed', failure_category: category, error, pr_url: null, created_at: at })

  it('stops automatic fixes, even on a sure diagnosis', () => {
    const attempts = [said('needs_human', '2026-11-20T00:00:00Z'), said('needs_human', '2026-11-27T00:00:00Z')]
    const v = decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts })
    expect(v).toMatchObject({ allowed: false, brake: 'needs_you' })
    expect((v as { reason: string }).reason).toContain('will not run it again on its own')
  })

  it('one answer, two different answers, or a PR in between leave it running', () => {
    const ok = (attempts: ReturnType<typeof said>[]) => decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts })
    expect(ok([said('needs_human', '2026-11-27T00:00:00Z')])).toEqual({ allowed: true })
    expect(ok([said('needs_human', '2026-11-20T00:00:00Z'), said('not_actionable', '2026-11-27T00:00:00Z')])).toEqual({ allowed: true })
    expect(ok([said('needs_human', '2026-11-20T00:00:00Z'), { ...said('needs_human', '2026-11-27T00:00:00Z'), pr_url: 'https://github.com/o/r/pull/9' }])).toEqual({ allowed: true })
  })

  it('a machine or account failure between the two answers is not a try: the streak holds', () => {
    const attempts = [
      said('needs_human', '2026-11-20T00:00:00Z'),
      said('agent_error', '2026-11-24T00:00:00Z', "You've hit your usage limit"),
      said('needs_human', '2026-11-27T00:00:00Z'),
    ]
    expect(decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts })).toMatchObject({ allowed: false, brake: 'needs_you' })
  })
})

describe('infra failures are not tries (r7.2)', () => {
  it('an out-of-usage, weekly-limit or reaped run is not a failed fix', () => {
    const failed = (error: string) => ({ status: 'failed', failure_category: 'agent_error', error })
    expect(isFailedFixTry(failed("You've hit your usage limit"))).toBe(false)
    expect(isFailedFixTry(failed('Weekly limit reached for this account'))).toBe(false)
    expect(isFailedFixTry(failed('Reaped: the fix worker stopped mid-run (no result after 30 min).'))).toBe(false)
    expect(isFailedFixTry(failed('The tests failed on the change'))).toBe(true)
  })
})
