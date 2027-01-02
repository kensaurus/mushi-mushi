/**
 * FILE: packages/server/src/__tests__/assessment.test.ts
 * PURPOSE: Honest confidence (ADR 0133): which kinds of sign a report carries, the evidence
 *          ladder, the probability words, the envelope stored on `reports.experience` (backward
 *          compatible), a person's correction, and the console mirror in step with the server.
 */
import { describe, expect, it } from 'vitest'
import {
  CONFIRMED_BY_LINE,
  EVIDENCE_LABEL,
  SIGNAL_QUIET_MS,
  baselineFalsifies,
  evidenceLevel,
  liveConfirmation,
  gradeOf,
  parseBreakdownUpdate,
  personRelabel,
  qualifierFor,
  signsOf,
  statusFor,
  type AssessableReport,
} from '../../supabase/functions/_shared/assessment.ts'
import { EVIDENCE_LEVELS, normalizeExperience, SIGN_KINDS } from '../../supabase/functions/_shared/experience-breakdown.ts'
import { experienceColumns, signalExperienceColumns, stage2ExperienceInput } from '../../supabase/functions/_shared/experience-writeback.ts'
import * as admin from '../../../../apps/admin/src/lib/assessment.ts'

const PERSON_TEXT: AssessableReport = { source: 'widget', description: 'My expense vanished after I saved it' }

describe('signsOf: kinds of sign (Peirce)', () => {
  it('a person’s words are a symbol; a check’s or a Signal’s generated text is not', () => {
    expect(signsOf(PERSON_TEXT)).toEqual(['symbol'])
    expect(signsOf({ source: 'widget', reporter_feeling: 'lost_or_reverted' })).toEqual(['symbol'])
    expect(signsOf({ source: 'code_audit', description: 'Unused export in util.ts' })).toEqual([])
    expect(signsOf({ source: 'sentry', signal_kind: 'behaviour', description: 'Rage click: 3x on button' })).toEqual([])
    expect(signsOf({ source: 'widget', proactive_trigger: 'window-error', description: 'TypeError' })).toEqual([])
  })

  it('a screenshot or a replay is an icon', () => {
    expect(signsOf({ ...PERSON_TEXT, screenshot_url: 'https://x/s.png' })).toEqual(['symbol', 'icon'])
    expect(signsOf({ custom_metadata: { replayPath: 'replays/1.json' }, source: 'sentry' })).toEqual(['icon'])
  })

  it('logs are an index only when they show a failure (the SDK attaches them to nearly every report)', () => {
    const quiet = { ...PERSON_TEXT, console_logs: [{ level: 'log', message: 'hi' }, { level: 'warn', message: 'dev' }], network_logs: [{ status: 200 }] }
    expect(signsOf(quiet)).toEqual(['symbol'])
    expect(signsOf({ ...PERSON_TEXT, console_logs: [{ level: 'error', message: 'boom' }] })).toEqual(['symbol', 'index'])
    expect(signsOf({ ...PERSON_TEXT, network_logs: [{ status: 500 }] })).toEqual(['symbol', 'index'])
    expect(signsOf({ ...PERSON_TEXT, network_logs: [{ status: 0, error: 'Failed to fetch' }] })).toEqual(['symbol', 'index'])
    expect(signsOf({ ...PERSON_TEXT, sentry_event_id: 'abc' })).toEqual(['symbol', 'index'])
    expect(signsOf({ ...PERSON_TEXT, breadcrumbs: [{ level: 'error', category: 'fetch' }] })).toEqual(['symbol', 'index'])
    expect(signsOf({ ...PERSON_TEXT, backend_spans: [{ span_json: { status: 'ERROR' } }] })).toEqual(['symbol', 'index'])
  })
})

describe('evidenceLevel: the ladder', () => {
  it('counts different kinds; two reports are still one kind', () => {
    expect(evidenceLevel({ signs: [] })).toBe('E0')
    expect(evidenceLevel({ signs: ['symbol'] })).toBe('E1')
    expect(evidenceLevel({ signs: ['symbol', 'symbol'] })).toBe('E1')
    expect(evidenceLevel({ signs: ['symbol', 'index'] })).toBe('E2')
    expect(evidenceLevel({ signs: ['symbol', 'icon', 'index'] })).toBe('E2')
  })

  it('E3 only when reproduced, E4 only when confirmed live; a contradiction lowers it by one', () => {
    expect(evidenceLevel({ signs: [], reproduced: true })).toBe('E3')
    expect(evidenceLevel({ signs: ['symbol'], reproduced: true, liveConfirmed: true })).toBe('E4')
    expect(evidenceLevel({ signs: ['symbol', 'index'], contradiction: 'screen said saved, log says the write failed' })).toBe('E1')
    expect(evidenceLevel({ signs: [], contradiction: 'x' })).toBe('E0')
    const g = gradeOf({ ...PERSON_TEXT, sentry_event_id: 'e' }, { contradiction: '  the screen said saved  ' })
    expect(g).toEqual({ level: 'E1', signs: ['symbol', 'index'], contradiction: 'the screen said saved' })
  })

  it('has the words people read', () => {
    expect(EVIDENCE_LABEL).toEqual({ E0: 'Guess', E1: 'One sign', E2: 'Two kinds of evidence agree', E3: 'Reproduced', E4: 'Confirmed live' })
  })
})

describe('qualifierFor: words for a calibrated probability', () => {
  it('maps the bands, and says nothing without a number', () => {
    expect([0.99, 0.95, 0.9, 0.8, 0.6, 0.5, 0.3, 0.2, 0.1].map(qualifierFor)).toEqual([
      'almost certain', 'almost certain', 'likely', 'likely', 'more likely than not', 'more likely than not', 'unlikely', 'unlikely', 'very unlikely',
    ])
    expect(qualifierFor(null)).toBeNull()
    expect(qualifierFor(Number.NaN)).toBeNull()
  })
})

describe('statusFor: known, likely, predicted', () => {
  it('a person → known; Signals and captured errors → likely; a check → predicted', () => {
    expect(statusFor(PERSON_TEXT)).toBe('known')
    expect(statusFor({ custom_metadata: { source: 'admin_test_report' }, source: 'sentry' })).toBe('known')
    expect(statusFor({ source: 'sentry', signal_kind: 'web_vital' })).toBe('likely')
    expect(statusFor({ source: 'sentry' })).toBe('likely')
    expect(statusFor({ source: 'code_audit' })).toBe('predicted')
    expect(statusFor({ source: 'widget', environment: { platform: 'audit' } })).toBe('predicted')
  })
})

describe('the stored envelope', () => {
  it('a row written before ADR 0133 reads back with no new keys', () => {
    const n = normalizeExperience({ primary: 'reg', confidence: 0.9, evidence: ['row gone after save'] }, 'stage2')
    for (const k of ['p_raw', 'p_method', 'p', 'grade', 'status', 'provisional', 'relabels']) expect(n.experience).not.toHaveProperty(k)
  })

  it('p is always null (nothing is calibrated yet); grade and relabels are cleaned', () => {
    const n = normalizeExperience({
      primary: 'reg',
      p: 0.97,
      p_raw: 1.4,
      p_method: 'guess',
      grade: { level: 'E2', signs: ['index', 'symbol', 'smell'] },
      status: 'certain',
      relabels: [{ from: 'ack', to: 'reg', by: 'person', reason: 'x', at: '2026-12-08T00:00:00Z' }, { to: 'crash', by: 'person', at: '2026-12-08T00:00:00Z' }],
    }, 'stage2').experience
    expect(n.p).toBeNull()
    expect(n.p_raw).toBe(1)
    expect(n.p_method).toBeNull()
    expect(n.grade).toEqual({ level: 'E2', signs: ['symbol', 'index'] })
    expect(n.provisional).toBe(true)
    expect(n.status).toBeNull()
    expect(n.relabels).toEqual([{ from: 'ack', to: 'reg', by: 'person', reason: 'x', at: '2026-12-08T00:00:00Z' }])
  })
})

describe('write-back fills the envelope from the report', () => {
  it('stage 2: the model’s own number before any cap, never a probability', () => {
    // No evidence lines: confidence is capped at 0.3, p_raw keeps what the model said.
    const cols = experienceColumns({ primary: 'mis', confidence: 0.97 }, 'stage2', { ...PERSON_TEXT, screenshot_url: 's.png' })!
    expect(cols.experience.confidence).toBe(0.3)
    expect(cols.experience.p_raw).toBe(0.97)
    expect(cols.experience.p_method).toBe('self_report')
    expect(cols.experience.p).toBeNull()
    expect(cols.experience.grade).toEqual({ level: 'E2', signs: ['symbol', 'icon'] })
    expect(cols.experience.status).toBe('known')
    expect(cols.experience.provisional).toBe(true)
    expect(cols.experience).not.toHaveProperty('relabels')
  })

  it('stage 2 changing a Signals rule code records a relabel and keeps the earlier ones', () => {
    const earlier = { from: null, to: 'ack', by: 'stage2', reason: null, at: '2026-12-01T00:00:00Z' }
    const cols = experienceColumns({ primary: 'wait', confidence: 0.8, evidence: ['spinner for 20s'] }, 'stage2', {
      ...PERSON_TEXT, eb_primary: 'ack', experience: { source: 'signal_rule', relabels: [earlier] },
    })!
    expect(cols.experience.relabels).toHaveLength(2)
    expect(cols.experience.relabels![1]).toMatchObject({ from: 'ack', to: 'wait', by: 'stage2' })
  })

  it('a stage 2 re-run merges with the stored experience: the System One answer and the relabels stay', () => {
    const sys1 = { choice: 'mis', p_top: 0.71, probabilities: { mis: 0.71, reg: 0.2 }, model: 'jev', cost: 0.0001, at: '2026-12-08T00:00:00Z' }
    const earlier = { from: 'ack', to: 'wait', by: 'stage2', reason: null, at: '2026-12-01T00:00:00Z' }
    const cols = experienceColumns({ primary: 'mis', confidence: 0.9, evidence: ['total differs'] }, 'stage2', {
      ...PERSON_TEXT, eb_primary: 'wait', experience: { source: 'stage2', confidence: 0.5, sys1, relabels: [earlier], intent: 'old' },
    })!
    const exp = cols.experience as unknown as Record<string, unknown>
    expect(exp.sys1).toEqual(sys1)
    expect(exp.relabels).toEqual([earlier, expect.objectContaining({ from: 'wait', to: 'mis', by: 'stage2' })])
    // What the writer owns is rewritten, not merged.
    expect(exp.confidence).toBe(0.9)
    expect(exp.intent).toBeNull()
  })

  it('the model cannot write the envelope itself', () => {
    const input = stage2ExperienceInput({ primary: 'reg', grade: { level: 'E4', signs: [] }, p: 0.99, relabels: [{ to: 'reg', by: 'person', at: '2026-12-08T00:00:00Z' }] }, {})!
    for (const k of ['grade', 'p', 'relabels']) expect(input).not.toHaveProperty(k)
  })

  it('a Signals rule: likely, a rule’s number, a guess', () => {
    const cols = signalExperienceColumns({ source: 'sentry', signal_kind: 'behaviour', description: 'Rage click: 3x on button[Play]' })!
    expect(cols.experience).toMatchObject({ status: 'likely', p_method: 'rule', p_raw: 0.6, p: null, grade: { level: 'E0', signs: [] }, provisional: true })
  })

  it('without the report (older callers) nothing new is written', () => {
    expect(experienceColumns({ primary: 'reg' }, 'stage2')!.experience).not.toHaveProperty('grade')
  })
})

describe('a person’s correction', () => {
  it('parses { primary, secondary?, reason? } strictly', () => {
    expect(parseBreakdownUpdate({ primary: 'mis', secondary: 'reg', reason: '  totals  differ\n on the receipt ' })).toEqual({
      ok: true, value: { primary: 'mis', secondary: 'reg', reason: 'totals differ on the receipt' },
    })
    expect(parseBreakdownUpdate({ primary: 'mis', secondary: 'mis' })).toEqual({ ok: true, value: { primary: 'mis', secondary: null, reason: null } })
    expect(parseBreakdownUpdate({ primary: 'crash' }).ok).toBe(false)
    expect(parseBreakdownUpdate({ primary: 'mis', secondary: 'none' }).ok).toBe(false)
    expect(parseBreakdownUpdate({ primary: 'none', secondary: 'reg' }).ok).toBe(false)
    expect(parseBreakdownUpdate({ primary: 'mis', reason: 'x'.repeat(201) }).ok).toBe(false)
    expect(parseBreakdownUpdate({ primary: 'mis', reason: 5 }).ok).toBe(false)
    expect(parseBreakdownUpdate('mis').ok).toBe(false)
    expect(parseBreakdownUpdate(null).ok).toBe(false)
  })

  it('sets the person as the source, keeps the model’s number on the relabel, and keeps the rest', () => {
    const prev = {
      eb_primary: 'exp',
      experience: {
        version: 'ebt-v1', source: 'stage2', intent: 'save', journey_stage: null, reversibility: null, harmed: [], relation: null,
        confidence: 0.9, evidence: ['said saved'], layer_trace: [], p_raw: 0.95, p_method: 'self_report', p: null,
        grade: { level: 'E2', signs: ['symbol', 'index'] }, status: 'known', provisional: true,
        sys1: { code: 'mis', p: 0.7 },
      },
    }
    const out = personRelabel(prev, { primary: 'mis', secondary: null, reason: 'the total is wrong' }, '2026-12-08T10:00:00.000Z')
    expect(out.eb_primary).toBe('mis')
    expect(out.eb_secondary).toBeNull()
    expect(out.experience.source).toBe('person')
    expect(out.experience.p_raw).toBeNull()
    expect(out.experience.p_method).toBeNull()
    expect(out.experience.intent).toBe('save')
    expect(out.experience.grade).toEqual({ level: 'E2', signs: ['symbol', 'index'] })
    expect(out.experience.relabels).toEqual([
      { from: 'exp', to: 'mis', by: 'person', reason: 'the total is wrong', at: '2026-12-08T10:00:00.000Z', from_p_raw: 0.95, from_source: 'stage2' },
    ])
    // The System One shadow answer is not this module's to drop.
    expect((out.experience as unknown as { sys1: unknown }).sys1).toEqual({ code: 'mis', p: 0.7 })
  })

  it('works on a report with no breakdown yet', () => {
    const out = personRelabel({ eb_primary: null, experience: null }, { primary: 'ack', secondary: 'wait', reason: null }, '2026-12-08T10:00:00.000Z')
    expect(out).toMatchObject({ eb_primary: 'ack', eb_secondary: 'wait', experience: { source: 'person', relabels: [{ from: null, to: 'ack', by: 'person' }] } })
  })
})

describe('the console mirror (apps/admin/src/lib/assessment.ts)', () => {
  const FIXTURES: AssessableReport[] = [
    PERSON_TEXT,
    { source: 'widget', reporter_feeling: 'nothing_happened' },
    { ...PERSON_TEXT, screenshot_path: 'a/b.png', console_logs: [{ level: 'error' }] },
    { source: 'code_audit', description: 'x', sentry_issue_url: 'https://sentry/x' },
    { source: 'sentry', signal_kind: 'behaviour', custom_metadata: { replayEvents: [] } },
    { source: 'widget', proactive_trigger: 'unhandled-rejection', description: 'x', network_logs: [{ status: 503 }] },
    { source: 'widget', environment: { platform: 'audit' }, description: 'x', breadcrumbs: [{ level: 'error' }] },
    { custom_metadata: { source: 'audit-loop-7' }, description: 'x', backend_spans: [{ span_json: { status: 'ok' } }] },
  ]

  it('has the same levels, kinds and words', () => {
    expect([...admin.EVIDENCE_LEVELS]).toEqual([...EVIDENCE_LEVELS])
    expect([...admin.SIGN_KINDS]).toEqual([...SIGN_KINDS])
    expect(admin.EVIDENCE_LABEL).toEqual(EVIDENCE_LABEL)
  })

  it('counts the same signs and reaches the same level', () => {
    for (const r of FIXTURES) {
      expect(admin.signsOf(r)).toEqual(signsOf(r))
      expect(admin.writtenByPerson(r)).toEqual(statusFor(r) === 'known')
      expect(admin.evidenceLevel({ signs: signsOf(r) })).toBe(evidenceLevel({ signs: signsOf(r) }))
    }
    for (const p of [null, 0.1, 0.2, 0.5, 0.8, 0.95, 1]) expect(admin.qualifierFor(p)).toBe(qualifierFor(p))
  })
})

// ADR 0139 (owner review 2026-12-09, P0-2): "Fixed" only at E4. E4 for a kind with no stop signal
// (lang, void, body, hab, most exp) comes from a person or an acceptance check; a stop signal also counts.
describe('liveConfirmation: E4, confirmed live', () => {
  const LIVE = '2026-12-01T00:00:00Z'
  const NOW = Date.parse(LIVE) + SIGNAL_QUIET_MS + 60_000
  const after = (h: number) => new Date(Date.parse(LIVE) + h * 3_600_000).toISOString()
  // A cloud runner against the deployed app: the only runs that say anything about production.
  const PROD = { provider: 'browserbase', target_url: 'https://app.example.com/checkout' }

  it('a verified report is confirmed by a person, or by its check when a re-check verified it', () => {
    expect(liveConfirmation({ status: 'verified', verified_at: LIVE })).toEqual({ by: 'person', at: LIVE })
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'ai_probe' })).toEqual({ by: 'check', at: null })
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'ai_rescan' })?.by).toBe('check')
    // REGRESSION (2027-01-02): bugs a security re-check closed read "A person confirmed it works."
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'security_recheck', resolution_at: LIVE })).toEqual({ by: 'check', at: LIVE })
  })

  it('a report fix-verifier moved to verified still says the acceptance check or the signal proved it', () => {
    // live-proof.ts writes resolution { kind, at } and leaves verified_at alone.
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'acceptance', resolution_at: after(2) })).toEqual({ by: 'acceptance', at: after(2) })
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'signal', resolution_at: after(72) })).toEqual({ by: 'signal', at: after(72) })
    // The reporter's "it works" later (it stamps verified_at, e.g. after a reopen and a new fix) is a person's.
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'acceptance', resolution_at: after(2), verified_at: after(100) })).toEqual({ by: 'person', at: after(100) })
    expect(liveConfirmation({ status: 'verified', resolution_kind: 'signal', resolution_at: after(72), verified_at: after(1) })?.by).toBe('signal')
  })

  it('shipped and live is not confirmed on its own: Live, not Fixed', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, now: NOW })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', now: NOW })).toBeNull()
    expect(liveConfirmation({ status: 'classified', live_at: LIVE, acceptance_runs: [{ status: 'passed', finished_at: after(1), ...PROD }] })).toBeNull()
  })

  it('an acceptance check made from the report that passed after the fix went live confirms it', () => {
    const c = liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [
      { status: 'failed', finished_at: after(-5), ...PROD },
      { status: 'passed', finished_at: after(2), ...PROD },
      { status: 'passed', finished_at: after(3), ...PROD },
    ] })
    expect(c).toEqual({ by: 'acceptance', at: after(2) })
    expect(liveConfirmation({ status: 'resolved', live_at: LIVE, acceptance_runs: [{ status: 'passed', finished_at: after(1), ...PROD }] })?.by).toBe('acceptance')
  })

  it('a pass before the fix was live, a failure after the last pass, or no live deploy proves nothing', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ status: 'passed', finished_at: after(-1), ...PROD }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [
      { status: 'passed', finished_at: after(1), ...PROD }, { status: 'failed', finished_at: after(2), ...PROD },
    ] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [
      { status: 'passed', finished_at: after(1), ...PROD }, { status: 'timeout', finished_at: after(2), ...PROD }, { status: 'running', finished_at: null, ...PROD },
    ] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: null, acceptance_runs: [{ status: 'passed', finished_at: after(1), ...PROD }] })).toBeNull()
    // pending and skipped runs are not verdicts: the newest verdict still decides.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [
      { status: 'passed', finished_at: after(1), ...PROD }, { status: 'skipped', finished_at: after(2), ...PROD },
    ] })?.by).toBe('acceptance')
  })

  it('a report with a stop signal is confirmed when Sentry has not seen it since the fix went live, for 72 hours', () => {
    const quiet = [{ last_seen_at: after(-2) }]
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: quiet, first_visit_at: after(1), now: NOW })).toEqual({ by: 'signal', at: after(72) })
    // Too soon after the deploy.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: quiet, first_visit_at: after(1), now: Date.parse(after(10)) })).toBeNull()
    // Seen again after the fix went live, or never recorded: not stopped.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: [{ last_seen_at: after(5) }], first_visit_at: after(1), now: NOW })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: [{ last_seen_at: null }], first_visit_at: after(1), now: NOW })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: [...quiet, { last_seen_at: after(1) }], first_visit_at: after(1), now: NOW })).toBeNull()
  })

  it('silence counts only when somebody used the app after the fix went live', () => {
    const base = { status: 'fixed', live_at: LIVE, sentry_links: [{ last_seen_at: after(-2) }], now: NOW }
    expect(liveConfirmation(base)).toBeNull()
    expect(liveConfirmation({ ...base, first_visit_at: null })).toBeNull()
    expect(liveConfirmation({ ...base, first_visit_at: after(-1) })).toBeNull()
    expect(liveConfirmation({ ...base, first_visit_at: after(80) })).toEqual({ by: 'signal', at: after(80) })
  })

  it('a pass on a dev machine or against a dev address says nothing about production', () => {
    const pass = { status: 'passed', finished_at: after(1) }
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ ...pass, provider: 'local', target_url: 'https://app.example.com' }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ ...pass, provider: 'browserbase', target_url: 'http://localhost:3000' }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ ...pass, provider: 'firecrawl_actions', target_url: null }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [pass] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ ...pass, provider: 'firecrawl_actions', target_url: 'https://app.example.com' }] })?.by).toBe('acceptance')
  })

  it('a reporter who said "not fixed" is never overruled by a check or a quiet signal', () => {
    // The reply keeps the first reopened_at (COALESCE) and has no time of its own: fail closed.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, regression_count: 1, acceptance_runs: [{ status: 'passed', finished_at: after(5), ...PROD }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, regression_count: 2, sentry_links: [{ last_seen_at: after(-1) }], first_visit_at: after(1), now: NOW })).toBeNull()
    // A person can still confirm it.
    expect(liveConfirmation({ status: 'verified', regression_count: 1 })?.by).toBe('person')
  })

  it('a kind with no stop signal never reaches E4 by waiting: only a person or an acceptance check', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, sentry_links: [], first_visit_at: after(1), now: NOW + 30 * 86_400_000 })).toBeNull()
  })

  it('a reopen after the fix went live beats every automatic proof', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, reopened_at: after(4), acceptance_runs: [{ status: 'passed', finished_at: after(5), ...PROD }] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, reopened_at: after(4), sentry_links: [{ last_seen_at: after(-1) }], first_visit_at: after(1), now: NOW })).toBeNull()
    // A reopen before this fix went live is an older story.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, reopened_at: after(-48), acceptance_runs: [{ status: 'passed', finished_at: after(5), ...PROD }] })?.by).toBe('acceptance')
  })

  it('the console says the same thing for each proof, and treats verified or a proof as E4', () => {
    expect(admin.CONFIRMED_BY_LINE).toEqual(CONFIRMED_BY_LINE)
    for (const line of Object.values(CONFIRMED_BY_LINE)) expect(line).not.toMatch(/\bfixed\b/i)
    expect(admin.reportEvidence({ ...PERSON_TEXT, status: 'verified' }).level).toBe('E4')
    expect(admin.reportEvidence({ ...PERSON_TEXT, status: 'fixed', live_confirmation: { by: 'acceptance', at: LIVE } }).level).toBe('E4')
    expect(admin.reportEvidence({ ...PERSON_TEXT, status: 'fixed', screenshot_url: 'https://x/s.png' }).level).toBe('E2')
  })
})

// D20 as changed by the owner's reviewer (2026-12-09): a check made at triage from the report's
// acceptance criteria counts for E4 only when it failed before the fix went live and passed after.
describe('liveConfirmation: an acceptance check made at triage must fail first', () => {
  const LIVE = '2026-12-01T00:00:00Z'
  const after = (h: number) => new Date(Date.parse(LIVE) + h * 3_600_000).toISOString()
  const PROD = { provider: 'firecrawl_actions', target_url: 'https://app.example.com/settings' }
  // A person approved it (the bug page's Make or Approve); without that it never counts.
  const failedFirst = { status: 'failed', at: after(-3), approved_at: after(-4) }
  const run = (status: string, h: number, baseline?: { status: string | null; at: string | null; approved_at?: string | null } | null) =>
    ({ status, finished_at: after(h), ...PROD, ...(baseline !== undefined ? { baseline } : {}) })

  it('failed before the fix went live, passed after: confirmed', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, failedFirst), run('passed', 3, failedFirst)] }))
      .toEqual({ by: 'acceptance', at: after(2) })
  })

  it('failed first and passed after, but no person approved it (triage made it in auto): not confirmed', () => {
    const unapproved = { status: 'failed', at: after(-3), approved_at: null }
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, unapproved)] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, { status: 'failed', at: after(-3) })] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, { ...unapproved, approved_at: 'not a date' })] })).toBeNull()
    // Its failures after the deploy still count against the fix, beside an older story's pass.
    const older = { status: 'passed', finished_at: after(2), ...PROD }
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [older, run('failed', 3, unapproved)] })).toBeNull()
  })

  it('approved after the fix went live still counts: the approval is of the check, its first result was before the deploy', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, { status: 'failed', at: after(-3), approved_at: after(1) })] }))
      .toEqual({ by: 'acceptance', at: after(2) })
  })

  it('no first result yet: a pass after the deploy proves nothing', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, null)] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, { status: null, at: null })] })).toBeNull()
  })

  it('passed first: it could not tell the bug from the fix, so it never counts', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, { status: 'passed', at: after(-3) })] })).toBeNull()
  })

  it('first result after the deploy, even a failure, cannot prove this fix', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 5, { status: 'failed', at: after(1) })] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 5, { status: 'failed', at: LIVE })] })).toBeNull()
  })

  it('failed first, then failed again after the deploy: not confirmed', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('failed', 2, failedFirst)] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [run('passed', 2, failedFirst), run('failed', 3, failedFirst)] })).toBeNull()
  })

  it('failed first and passed after, but reopened after the deploy or the reporter said "not fixed": not confirmed', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, reopened_at: after(1), acceptance_runs: [run('passed', 2, failedFirst)] })).toBeNull()
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, regression_count: 1, acceptance_runs: [run('passed', 2, failedFirst)] })).toBeNull()
    expect(liveConfirmation({ status: 'reopened', live_at: LIVE, acceptance_runs: [run('passed', 2, failedFirst)] })).toBeNull()
  })

  it('a check on a computer, not in the cloud, never counts, whatever its first result', () => {
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [{ ...run('passed', 2, failedFirst), provider: 'local' }] })).toBeNull()
  })

  it('stories not made at triage keep the older rule beside a triage check that does not count', () => {
    const older = { status: 'passed', finished_at: after(2), ...PROD }
    // The older story's pass confirms; the triage check that passed first adds nothing.
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [older, run('passed', 3, { status: 'passed', at: after(-2) })] }))
      .toEqual({ by: 'acceptance', at: after(2) })
    // A failure of that triage check after the deploy still counts against the fix (fail closed).
    expect(liveConfirmation({ status: 'fixed', live_at: LIVE, acceptance_runs: [older, run('failed', 3, { status: 'passed', at: after(-2) })] })).toBeNull()
  })

  it('baselineFalsifies: absent means an older story; otherwise failed, and before the deploy', () => {
    expect(baselineFalsifies(undefined, LIVE)).toBe(true)
    expect(baselineFalsifies(null, LIVE)).toBe(false)
    expect(baselineFalsifies(failedFirst, LIVE)).toBe(true)
    expect(baselineFalsifies(failedFirst, null)).toBe(false)
    expect(baselineFalsifies({ status: 'error', at: after(-3) }, LIVE)).toBe(false)
    expect(baselineFalsifies({ status: 'failed', at: null }, LIVE)).toBe(false)
    // Failed first, before the deploy, but no person approved it: fail closed.
    expect(baselineFalsifies({ status: 'failed', at: after(-3) }, LIVE)).toBe(false)
    expect(baselineFalsifies({ status: 'failed', at: after(-3), approved_at: null }, LIVE)).toBe(false)
  })
})
