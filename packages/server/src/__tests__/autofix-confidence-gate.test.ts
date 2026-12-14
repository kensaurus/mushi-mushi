/**
 * The dial and the certified-kind rules for fixes Mushi Mushi starts on its own
 * (ADR 0075 §5, §6; ADR 0134; _shared/autofix-brakes.ts decideAutomaticFixGate).
 * Until 2026-12-08 the gate read the model's own confidence at 0.8; that number did
 * not rank which fixes shipped, so the kind of report decides now.
 */
import { describe, expect, it } from 'vitest'
import {
  PUBLIC_REPORT_REASON,
  UNCERTIFIED_LANE_REASON,
  decideAutomaticFixGate,
  fromPublicChannel,
  isFailedFixTry,
  reportFromPerson,
  selfPickBlock,
  uncertifiedFor,
} from '../../supabase/functions/_shared/autofix-brakes.ts'
import { strataMap, type StratumVerdict } from '../../supabase/functions/_shared/fix-outcome-strata.ts'

const kind = (method: StratumVerdict['method'], source_kind: StratumVerdict['source_kind'], auto: boolean, spend = auto): StratumVerdict => ({
  method,
  source_kind,
  n: 80,
  shipped_ok: auto ? 60 : 20,
  look_first: false,
  auto_certified: auto,
  spend_certified: spend,
})
/** Stage 2 check findings and Stage 1 widget reports provably ship; Stage 1 checks only clear spend-down. */
const STRATA = strataMap([kind('stage2', 'check', true), kind('stage1', 'widget', true), kind('stage1', 'check', false, true), kind('stage1', 'sentry', false)])

// A person's report Stage 2 read: its kind (stage2 × widget) is not certified.
const personReport = { source: null, proactive_trigger: null, confidence: 0.4, stage2_model: 'claude', stage2_analysis: { confidence: 0.7 } }
// A person's report Stage 1 read: certified, whatever the number.
const surePersonReport = { source: 'widget', proactive_trigger: null, confidence: 0.9, stage1_model: 'claude' }
const rageTapGuess = { source: 'sentry', proactive_trigger: null, confidence: 0.55, stage1_model: 'claude' }
const confidentCheck = { source: 'code_audit', confidence: 0.92, stage2_model: 'claude', stage2_analysis: { confidence: 0.92 } }

const gate = (input: Omit<Parameters<typeof decideAutomaticFixGate>[0], 'strata'>) => decideAutomaticFixGate({ ...input, strata: STRATA })
const selfPick = (r: Record<string, unknown>, opts: { publicReportsWait?: boolean } = {}) => selfPickBlock(r, { ...opts, strata: STRATA })

describe('uncertifiedFor (ADR 0134: the kind of report decides, never the model number)', () => {
  it('a certified kind may start on its own at any number; an uncertified one may not at any number', () => {
    expect(uncertifiedFor(surePersonReport, STRATA)).toBe(false)
    expect(uncertifiedFor({ ...surePersonReport, confidence: 0.1 }, STRATA)).toBe(false)
    expect(uncertifiedFor(rageTapGuess, STRATA)).toBe(true)
    expect(uncertifiedFor({ ...rageTapGuess, confidence: 0.99 }, STRATA)).toBe(true)
  })

  // 2026-12-05: anyone can send a widget report, so a person's report gets no pass.
  it("a person's report needs a certified kind like any other; only the owner test sample is exempt", () => {
    expect(reportFromPerson(personReport)).toBe(true)
    expect(uncertifiedFor(personReport, STRATA)).toBe(true)
    expect(reportFromPerson({ proactive_trigger: 'rage-click', confidence: 0.1 })).toBe(true)
    expect(uncertifiedFor({ source: 'sentry', custom_metadata: { source: 'admin_test_report' }, confidence: 0 }, STRATA)).toBe(false)
    expect(uncertifiedFor({ source: 'sentry', custom_metadata: { source: 'admin_test_report' } }, null)).toBe(false)
  })

  it('fails closed: no strata, no model read it, or Stage 2 called it ambiguous', () => {
    expect(uncertifiedFor(surePersonReport, null)).toBe(true)
    expect(uncertifiedFor(surePersonReport, new Map())).toBe(true)
    expect(uncertifiedFor({ source: 'widget', confidence: 0.4, stage1_model: 'heuristic' }, STRATA)).toBe(true)
    expect(uncertifiedFor({ ...confidentCheck, stage2_analysis: { confidence: 0.3 } }, STRATA)).toBe(true)
    expect(uncertifiedFor({ source: 'site_watch', confidence: null }, STRATA)).toBe(true)
  })

  it('spend-down has its own, lower bar (prepaid credits)', () => {
    const check = { source: 'code_audit', confidence: 0.95, stage1_model: 'claude' }
    expect(uncertifiedFor(check, STRATA, 'auto')).toBe(true)
    expect(uncertifiedFor(check, STRATA, 'spend_down')).toBe(false)
  })

  // 2026-12-01: an older audit loop filed findings through the widget (metadata 'audit-loop-…',
  // platform 'audit'). They are not a person's report, and their kind is read from reports.source.
  it('an audit-loop finding filed through the widget is a machine finding, not a person', () => {
    expect(reportFromPerson({ source: 'widget', platform: 'web', confidence: 0.1 })).toBe(true)
    expect(reportFromPerson({ source: 'widget', platform: 'audit', confidence: 0.5 })).toBe(false)
    expect(reportFromPerson({ source: 'widget', custom_metadata: { source: 'audit-loop-2026-10-26' }, confidence: 0.5 })).toBe(false)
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
      expect(gate({ mode, report: personReport, attempts: [] })).toMatchObject({ allowed: false, brake: 'autonomy' })
    }
  })

  it('"confident" starts on a person report and a finding whose kinds are certified', () => {
    expect(gate({ mode: 'confident', report: surePersonReport, attempts: [] })).toEqual({ allowed: true })
    expect(gate({ mode: 'confident', report: confidentCheck, attempts: [] })).toEqual({ allowed: true })
  })

  it('"confident" does not start on a widget report whose kind is not certified', () => {
    const v = gate({ mode: 'confident', report: personReport, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'uncertified_kind' })
    // ADR 0133: never a number in the words.
    if (!v.allowed) expect(v.reason).toBe('Skipped: a person reported it, but fixes for reports like this have not shipped often enough, so Mushi Mushi drafts a fix only when you ask.')
  })

  it('"confident" starts nothing on its own before the first nightly fit (fail closed)', () => {
    const v = decideAutomaticFixGate({ mode: 'confident', report: surePersonReport, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'uncertified_kind' })
  })

  it('a content claim (a price, a translation…) is never started on its own, in any position, however sure', () => {
    const price = { source: 'widget', confidence: 0.99, stage1_model: 'claude', summary: 'Plus price is wrong', description: 'The price of Plus is wrong, it should be 500 yen.' }
    const labelled = { source: 'widget', confidence: 0.95, stage1_model: 'claude', summary: 'Lesson 3 wording', stage2_analysis: { contentClaim: 'translation' } }
    for (const mode of ['confident'] as const) {
      const v = gate({ mode, report: price, attempts: [] })
      expect(v).toMatchObject({ allowed: false, brake: 'content_claim' })
      if (!v.allowed) expect(v.reason).toContain('a price is wrong')
      expect(gate({ mode, report: labelled, attempts: [] })).toMatchObject({ allowed: false, brake: 'content_claim' })
    }
    for (const mode of ['diagnose_only', 'on_request'] as const) {
      expect(gate({ mode, report: price, attempts: [] }).allowed).toBe(false)
    }
    // Stage 2 saying "none" and code words keep a real bug fixable.
    const bug = { source: 'widget', confidence: 0.95, stage1_model: 'claude', summary: 'Checkout button does nothing', stage2_analysis: { contentClaim: 'none' } }
    expect(gate({ mode: 'confident', report: bug, attempts: [] })).toEqual({ allowed: true })
  })

  it('"confident" does not start on a machine guess whose kind is not certified', () => {
    const v = gate({ mode: 'confident', report: rageTapGuess, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'uncertified_kind' })
    if (!v.allowed) expect(v.reason).not.toMatch(/\d+%/)
  })

  it('after one failed try on a machine guess it stops and asks a person', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    const v = gate({ mode: 'confident', report: rageTapGuess, attempts: failed })
    expect(v).toMatchObject({ allowed: false, brake: 'needs_you' })
    if (!v.allowed) expect(v.reason).toMatch(/^Needs you:/)
  })

  it('a security finding a person set for later is not fixed on its own before its day (ADR 0095)', () => {
    const later = { source: 'security_check', confidence: 1, stage2_model: 'claude', custom_metadata: { security_check: { later: { until: '2027-01-15', reason: 'after adoption' } } } }
    const v = gate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-14T23:00:00Z') })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('until 2027-01-15')
    expect(gate({ mode: 'confident', report: later, attempts: [], now: new Date('2027-01-15T00:00:00Z') })).toEqual({ allowed: true })
  })

  it("a 'made outside your migrations' finding is never fixed on its own: keep or remove is the person's call (ADR 0095)", () => {
    const drift = { source: 'security_check', confidence: 1, custom_metadata: { security_check: { person_only: true } } }
    const v = gate({ mode: 'confident', report: drift, attempts: [] })
    expect(v).toMatchObject({ allowed: false, brake: 'autonomy' })
    if (!v.allowed) expect(v.reason).toContain('Choose on Security, then Fix it')
    // Even after a choice: the person starts that fix.
    const chosen = { ...drift, custom_metadata: { security_check: { person_only: true, remove: { objects: ['public.execute_sql'] } } } }
    expect(gate({ mode: 'confident', report: chosen, attempts: [] }).allowed).toBe(false)
  })

  it('a failed try on a certified kind does not stop the retry (the other brakes still apply)', () => {
    const failed = [{ status: 'failed', failure_category: 'no_relevant_code' }]
    expect(gate({ mode: 'confident', report: surePersonReport, attempts: failed })).toEqual({ allowed: true })
  })
})

// ADR 0075 amendment (2026-12-06), release flag public_reports_wait (ADR 0122).
describe('a spend-down dispatch is certified at the spend-down bound (ADR 0134 §4)', () => {
  // 2026-12-14: spend-down picked kinds certified for prepaid credits, and fix-worker skipped them at the automatic bound.
  const spendOnlyKind = { source: 'code_audit', confidence: 0.9, stage1_model: 'claude' }
  it('a kind certified for spend-down only runs for spend-down, not for an automatic fix', () => {
    expect(gate({ mode: 'confident', report: spendOnlyKind, attempts: [] }).allowed).toBe(false)
    expect(gate({ mode: 'confident', report: spendOnlyKind, attempts: [], purpose: 'spend_down' })).toEqual({ allowed: true })
  })
  it('a kind certified for neither stays held, whatever the purpose', () => {
    expect(gate({ mode: 'confident', report: rageTapGuess, attempts: [], purpose: 'spend_down' }).allowed).toBe(false)
  })
})

describe('public reports wait for the team', () => {
  it('with the flag, a sure widget or SDK report waits, the console test sample too; a check and Sentry do not', () => {
    const wait = (report: Record<string, unknown>) => gate({ mode: 'confident', report, attempts: [], publicReportsWait: true })
    expect(wait(surePersonReport)).toMatchObject({ allowed: false, brake: 'public_report', reason: PUBLIC_REPORT_REASON })
    expect(wait({ source: 'sdk', confidence: 0.95 })).toMatchObject({ allowed: false, brake: 'public_report' })
    expect(wait({ source: null, confidence: 0.95 })).toMatchObject({ allowed: false, brake: 'public_report' })
    expect(wait(confidentCheck)).toEqual({ allowed: true })
    // Sentry is not a public channel: it is held back by its uncertified kind, not by the flag.
    expect(wait({ source: 'sentry', confidence: 0.95, stage1_model: 'claude' })).toMatchObject({ allowed: false, brake: 'uncertified_kind' })
    expect(wait({ source: 'widget', confidence: 0.95, custom_metadata: { source: 'admin_test_report' } })).toMatchObject({ allowed: false, brake: 'public_report' })
  })

  it('without the flag, nothing changes', () => {
    expect(gate({ mode: 'confident', report: surePersonReport, attempts: [] })).toEqual({ allowed: true })
    expect(selfPick(surePersonReport)).toBeNull()
  })

  it('a lane or the Cursor plugin leaves a public report for the team too', () => {
    expect(selfPick(surePersonReport, { publicReportsWait: true })).toBe(PUBLIC_REPORT_REASON)
    expect(selfPick(confidentCheck, { publicReportsWait: true })).toBeNull()
    expect(fromPublicChannel({ source: 'api' })).toBe(false)
  })

  it('a lane leaves an uncertified kind for a person, in words', () => {
    expect(selfPick(rageTapGuess)).toBe(UNCERTIFIED_LANE_REASON)
    expect(UNCERTIFIED_LANE_REASON).not.toMatch(/\d/)
  })
})

// r7.2 (2026-12-06): the same "needs a person" answer came back every week, 6 to 9 runs per report.
describe('the same no-PR answer twice in a row', () => {
  const said = (category: string, at: string, error = 'Agent needs a person: only the owner can do this.') => ({ status: 'failed', failure_category: category, error, pr_url: null, created_at: at })

  it('stops automatic fixes, even on a sure diagnosis', () => {
    const attempts = [said('needs_human', '2026-11-20T00:00:00Z'), said('needs_human', '2026-11-27T00:00:00Z')]
    const v = gate({ mode: 'confident', report: surePersonReport, attempts })
    expect(v).toMatchObject({ allowed: false, brake: 'needs_you' })
    expect((v as { reason: string }).reason).toContain('will not run it again on its own')
  })

  it('one answer, two different answers, or a PR in between never read as the same answer twice', () => {
    const ok = (attempts: ReturnType<typeof said>[]) => gate({ mode: 'confident', report: surePersonReport, attempts })
    expect(ok([said('needs_human', '2026-11-27T00:00:00Z')])).toEqual({ allowed: true })
    // Two attempts spend the per-report budget (review r3 P1-2, report-auto-budget.ts): automatic work
    // stops for that reason, never for "the same answer twice".
    const twoDifferent = ok([said('needs_human', '2026-11-20T00:00:00Z'), said('not_actionable', '2026-11-27T00:00:00Z')])
    const prBetween = ok([said('needs_human', '2026-11-20T00:00:00Z'), { ...said('needs_human', '2026-11-27T00:00:00Z'), pr_url: 'https://github.com/o/r/pull/9' }])
    for (const v of [twoDifferent, prBetween]) {
      expect(v).toMatchObject({ allowed: false, brake: 'report_budget', pause: 'fix_budget' })
      expect((v as { reason: string }).reason).not.toContain('will not run it again on its own')
    }
  })

  it('a machine or account failure between the two answers is not a try: the streak holds', () => {
    const attempts = [
      said('needs_human', '2026-11-20T00:00:00Z'),
      said('agent_error', '2026-11-24T00:00:00Z', "You've hit your usage limit"),
      said('needs_human', '2026-11-27T00:00:00Z'),
    ]
    expect(gate({ mode: 'confident', report: surePersonReport, attempts })).toMatchObject({ allowed: false, brake: 'needs_you' })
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
