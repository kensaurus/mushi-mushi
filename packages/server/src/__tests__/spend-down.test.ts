/**
 * FILE: spend-down.test.ts
 * PURPOSE: Spend-down mode (ADR 0028). The rules in _shared/spend-down.ts,
 *          and the worker on an in-memory database: which apps a key pays
 *          for (ADR 0023), the window, the daily limit, the auto-fix caps,
 *          the 3-running bound, the 7-day re-dispatch cooldown, the 1.3
 *          boost for Sentry or stack evidence, and the dispatch metadata
 *          fix-worker reads (cursor_cloud, model, trigger); a pinned-key
 *          failure is eligible on the next tick; the stop-loss
 *          (Wilson-bound entry, 20-sample cold start, hysteresis, daily probe,
 *          probe recovery, 14-day aging, Resume, transition-only log lines,
 *          carry-forward) and the scoreboard rollup.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { CERTIFIED_KINDS } from './__stubs__/certified-strata.ts'
import { createHealthGate } from '../../supabase/functions/_shared/health-gate.ts'
import { fromSetupGap } from '../../supabase/functions/_shared/health-checks.ts'
import { reportLane } from '../../supabase/functions/_shared/report-signal.ts'
import { autofixKeyGap, followupKeyGap } from '../../supabase/functions/_shared/setup-gaps.ts'
import {
  cachedYieldSamples,
  keyDispatchesToday,
  openPrBrake,
  type SpendDownYieldCache,
} from '../../supabase/functions/_shared/spend-down-db.ts'
import {
  classifySpendDownRun,
  startedAnAgent,
  effectiveStopLossResets,
  firstCursorKeyFor,
  previousPauseStates,
  SPEND_DOWN_MAX_HOLD_RATE,
  SPEND_DOWN_MAX_NO_PR_SHARE,
  SPEND_DOWN_MIN_MERGE_RATE,
  SPEND_DOWN_MIN_SAMPLES,
  SPEND_DOWN_PROBE_RECOVERY,
  SPEND_DOWN_PROBES_PER_DAY,
  SPEND_DOWN_RESUME_HOLD_RATE,
  SPEND_DOWN_RESUME_MERGE_RATE,
  SPEND_DOWN_RESUME_NO_PR_SHARE,
  SPEND_DOWN_SAMPLE_MAX_AGE_DAYS,
  SPEND_DOWN_WILSON_Z,
  SPEND_DOWN_YIELD_WINDOW,
  spendDownScoreboard,
  spendDownStopLoss,
  wilsonInterval,
  type SpendDownPauseState,
  type SpendDownRunRow,
  type SpendDownYieldRun,
  projectCapacity,
  rankSpendDownCandidates,
  reportHasCheapEvidence,
  reportsWithNoRetryVerdict,
  reportsToRetryAfterKeyLimit,
  reportsToRetryAfterHold,
  isCursorKeyLimitError,
  isSpendDownPinnedKeyUnavailable,
  SPEND_DOWN_CANDIDATE_COLUMNS,
  spendDownCandidateFromReport,
  type CursorPoolKey,
  SPEND_DOWN_STOP_AUTOFIX_OFF,
  SPEND_DOWN_STOP_NO_REPORT,
  spendDownDispatchMetadata,
  spendDownIdleReasons,
  spendDownOutrankNote,
  spendDownProjectIds,
  spendDownPayerFor,
  poolAtCap,
  spendDownWindow,
  type SpendDownKey,
} from '../../supabase/functions/_shared/spend-down.ts'

const logLines = vi.hoisted(() => [] as Array<{ msg: string; ctx: Record<string, unknown> }>)
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) {
    logger[level] = (msg: string, ctx: Record<string, unknown> = {}) => logLines.push({ msg, ctx })
  }
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ dispatchFixForReport: async () => ({ ok: true }) }))
vi.mock('../../supabase/functions/_shared/autofix-budget.ts', () => ({ checkAutofixBudget: async () => ({ allowed: true }) }))

let worker: typeof import('../../supabase/functions/spend-down-worker/index.ts')
beforeAll(async () => {
  worker = await import('../../supabase/functions/spend-down-worker/index.ts')
})

const NOW = new Date('2026-10-20T09:00:00Z')
const ORG = '0000000a-0000-4000-8000-000000000000'
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'
const P3 = '1000000c-0000-4000-8000-000000000000'

const key = (over: Partial<SpendDownKey> = {}): SpendDownKey => ({
  id: 'k1',
  provider_slug: 'cursor',
  project_id: null,
  organization_id: ORG,
  status: 'active',
  credits_expire_at: '2026-10-25T00:00:00Z',
  spend_down_enabled: true,
  spend_down_model: 'grok-4.7?reasoning_effort=xhigh&context=500k',
  spend_down_daily_limit: 10,
  spend_down_window_days: 14,
  ...over,
})

describe('spendDownWindow', () => {
  it('is active between expiry minus the window and expiry', () => {
    expect(spendDownWindow(key(), NOW)).toMatchObject({ state: 'active', startsAt: '2026-10-11T00:00:00.000Z' })
  })
  it('waits before the window, stops at expiry, and is off without a date or for other providers', () => {
    expect(spendDownWindow(key({ credits_expire_at: '2026-12-31T00:00:00Z' }), NOW).state).toBe('not_started')
    expect(spendDownWindow(key({ credits_expire_at: '2026-10-20T08:00:00Z' }), NOW).state).toBe('expired')
    expect(spendDownWindow(key({ credits_expire_at: null }), NOW).state).toBe('off')
    expect(spendDownWindow(key({ provider_slug: 'openai' }), NOW).state).toBe('off')
    expect(spendDownWindow(key({ spend_down_enabled: false }), NOW).state).toBe('off')
  })
  it('does not spend a key that failed its test or is out of quota', () => {
    expect(spendDownWindow(key({ status: 'auth_failed' }), NOW).state).toBe('key_unusable')
  })
})

describe('spendDownProjectIds: the apps where this key is the resolver\'s first pick (ADR 0023)', () => {
  const project = (id: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, autofix_enabled: true, has_repo: true, has_legacy_key: false, ...over,
  })
  const pool = (id: string, over: Partial<CursorPoolKey> = {}): CursorPoolKey => ({
    id, project_id: null, organization_id: ORG, priority: 100, status: 'active', test_status: 'ok', ...over,
  })
  const projects = [project(P1), project(P2), project(P3, { autofix_enabled: false })]

  it('a shared key serves apps without a usable key of their own, with auto-fix on and a repo', () => {
    const keys = [pool('k1'), pool('own', { project_id: P2, organization_id: null })]
    expect(spendDownProjectIds(key(), projects, keys)).toEqual([P1])
  })

  it("an app's own key serves that app only, and a legacy key beats a shared one", () => {
    const keys = [pool('k1'), pool('own', { project_id: P2, organization_id: null })]
    expect(spendDownProjectIds({ id: 'own' }, projects, keys)).toEqual([P2])
    expect(spendDownProjectIds(key(), [project(P1, { has_legacy_key: true })], keys)).toEqual([])
  })

  it('with two shared keys, only the one the resolver picks first pays (priority), and a tie pays for nothing', () => {
    const second = pool('k2', { priority: 50 })
    expect(spendDownProjectIds(key(), [project(P1)], [pool('k1'), second])).toEqual([])
    expect(spendDownProjectIds({ id: 'k2' }, [project(P1)], [pool('k1'), second])).toEqual([P1])
    expect(spendDownProjectIds(key(), [project(P1)], [pool('k1'), pool('k2')])).toEqual([])
  })

  it('two own keys on one app: the lower priority wins; a key that failed its test is skipped', () => {
    const a = pool('a', { project_id: P1, organization_id: null, priority: 10 })
    const b = pool('b', { project_id: P1, organization_id: null, priority: 20 })
    expect(firstCursorKeyFor(project(P1), [a, b])).toBe('a')
    expect(firstCursorKeyFor(project(P1), [{ ...a, test_status: 'auth_failed' }, b])).toBe('b')
    expect(firstCursorKeyFor(project(P1), [{ ...a, status: 'disabled' }, pool('k1')])).toBe('k1')
  })

  it('a quota hold is not a first pick, so the next org key pays', () => {
    const ayako = pool('ayako', { priority: 10 })
    const spare = pool('spare', { priority: 50 })
    const held = [
      { ...ayako, status: 'quota_exhausted', test_status: 'error_quota' },
      { ...ayako, status: 'quota_exhausted', test_status: 'ok' },
    ]
    for (const row of held) {
      expect(firstCursorKeyFor(project(P1), [row, spare])).toBe('spare')
      expect(spendDownProjectIds({ id: 'spare' }, [project(P1)], [row, spare])).toEqual([P1])
    }
  })

  it('a quota hold stays skipped after exhausted_until passes until a re-test sets status active', () => {
    const now = Date.parse('2026-10-24T13:00:00Z')
    const ayako = pool('ayako', {
      priority: 10,
      status: 'quota_exhausted',
      test_status: 'error_quota',
      exhausted_until: '2026-10-24T12:00:00Z',
    })
    const spare = pool('spare', { priority: 50 })
    expect(firstCursorKeyFor(project(P1), [ayako, spare], now)).toBe('spare')
    expect(spendDownWindow(key({ id: 'ayako', status: 'quota_exhausted' }), new Date(now)).state).toBe('key_unusable')
    const restored = { ...ayako, status: 'active', test_status: 'ok' }
    expect(firstCursorKeyFor(project(P1), [restored, spare], now)).toBe('ayako')
  })

  it('an active key whose last test was error_quota still pays; exhausted_until still hands the apps over', () => {
    const ayako = pool('ayako', { priority: 10, test_status: 'error_quota' })
    const spare = pool('spare', { priority: 50 })
    const now = Date.parse('2026-10-24T00:00:00Z')
    expect(firstCursorKeyFor(project(P1), [ayako, spare], now)).toBe('ayako')
    expect(spendDownProjectIds({ id: 'ayako' }, [project(P1)], [ayako, spare])).toEqual([P1])
    const usedUp = { ...ayako, exhausted_until: '2099-01-01T00:00:00Z' }
    expect(firstCursorKeyFor(project(P1), [usedUp, spare], now)).toBe('spare')
  })

  describe('2026-12-16: a first key at its cap of the tick\'s pool hands the app to the next spend-down key', () => {
    const at = '2026-10-20T08:55:00Z'
    const reading = (first: number, other: number) => ({ at, first, other, total: null, resetAt: '2026-10-25T00:00:00Z', onDemand: { enabled: false, spentCents: 0 }, firstModels: null, plan: null, prev: null })
    const ks = (first: number, other: number) => pool('ks', { priority: 49, spend_down_enabled: true, usage_reading: reading(first, other), usage_cap_first: 97, usage_cap_other: 98 })
    const kenji = (first = 30, other = 36) => pool('kenji', { priority: 51, spend_down_enabled: true, usage_reading: reading(first, other), usage_cap_first: 97, usage_cap_other: 98 })
    const suzu = pool('suzu', { priority: 200, spend_down_enabled: false, usage_reading: reading(10, 10) })
    const first = { pool: 'first' as const, now: NOW }

    it('at the cap: the next spend-down key pays for the app; the capped key no longer does', () => {
      const keys = [ks(97, 50), kenji()]
      expect(spendDownProjectIds({ id: 'kenji' }, [project(P1)], keys, undefined, first)).toEqual([P1])
      expect(spendDownProjectIds({ id: 'ks' }, [project(P1)], keys, undefined, first)).toEqual([])
      // Strict to the pool: room in Other does not keep a full Cursor pool first for a Cursor-pool tick.
      expect(poolAtCap(ks(97, 50), 'first', NOW)).toBe(true)
      expect(poolAtCap(ks(97, 50), 'other', NOW)).toBe(false)
    })

    it('use it or lose it: the spend-down key whose plan resets first pays, from the meter, with no cron (2026-12-19)', () => {
      const ends = (k: ReturnType<typeof kenji>, resetAt: string) => ({ ...k, usage_reading: { ...(k.usage_reading as object), resetAt } })
      const late = ends(ks(10, 10), '2026-10-30T00:00:00Z')
      const soon = ends(kenji(), '2026-10-22T00:00:00Z')
      // ks is the owner's first key (priority 49) but kenji's credit ends first: kenji pays this tick.
      expect(spendDownPayerFor(project(P1), [late, soon], NOW.getTime(), undefined, first)).toBe('kenji')
      expect(spendDownProjectIds({ id: 'ks' }, [project(P1)], [late, soon], undefined, first)).toEqual([])
      // At its cap, out of spend-down, of another scope, or with no reading: the owner's order stands.
      expect(spendDownPayerFor(project(P1), [late, ends(kenji(97, 60), '2026-10-22T00:00:00Z')], NOW.getTime(), undefined, first)).toBe('ks')
      expect(spendDownPayerFor(project(P1), [late, { ...soon, spend_down_enabled: false }], NOW.getTime(), undefined, first)).toBe('ks')
      expect(spendDownPayerFor(project(P1), [late, { ...soon, organization_id: 'another-org' }], NOW.getTime(), undefined, first)).toBe('ks')
      expect(spendDownPayerFor(project(P1), [{ ...late, usage_reading: null }, soon], NOW.getTime(), undefined, first)).toBe('ks')
      // Without the spend-down tick (an owner's own dispatch), nothing changes either.
      expect(spendDownPayerFor(project(P1), [late, soon], NOW.getTime())).toBe('ks')
    })

    it('below the cap ("ahead" of pace or not) nothing is handed over: the first key keeps the app', () => {
      const keys = [ks(96.1, 50), kenji()]
      expect(spendDownProjectIds({ id: 'kenji' }, [project(P1)], keys, undefined, first)).toEqual([])
      expect(spendDownProjectIds({ id: 'ks' }, [project(P1)], keys, undefined, first)).toEqual([P1])
    })

    it('no other key under its cap: nobody pays for the app this tick', () => {
      const keys = [ks(97, 50), kenji(97, 60)]
      expect(spendDownPayerFor(project(P1), keys, NOW.getTime(), undefined, first)).toBeNull()
      expect(spendDownProjectIds({ id: 'kenji' }, [project(P1)], keys, undefined, first)).toEqual([])
    })

    it('a key with spend-down off is never a fallback, even with room and a lower priority number', () => {
      const keys = [ks(97, 50), { ...suzu, priority: 1 + 50 }, kenji(97, 60)]
      expect(spendDownPayerFor(project(P1), keys, NOW.getTime(), undefined, first)).toBeNull()
      expect(spendDownProjectIds({ id: 'suzu' }, [project(P1)], keys, undefined, first)).toEqual([])
      // With a spend-down key under its cap, that one pays, not suzu.
      expect(spendDownPayerFor(project(P1), [ks(97, 50), suzu, kenji()], NOW.getTime(), undefined, first)).toBe('kenji')
    })

    it('a stale reading is not a cap: without a fresh meter nothing is handed over', () => {
      const stale = pool('ks', { priority: 49, spend_down_enabled: true, usage_reading: { ...reading(99, 99), at: '2026-10-19T00:00:00Z' }, usage_cap_first: 97 })
      expect(spendDownProjectIds({ id: 'ks' }, [project(P1)], [stale, kenji()], undefined, first)).toEqual([P1])
    })

    it('without a handover pool (the console and radar readers), the resolver\'s first pick only, as before', () => {
      expect(spendDownProjectIds({ id: 'ks' }, [project(P1)], [ks(97, 50), kenji()])).toEqual([P1])
    })
  })
})

describe('spendDownIdleReasons', () => {
  const now = new Date('2026-10-05T09:00:00Z')
  const at = '2026-10-05T08:58:00Z'
  const active = { state: 'active' as const, servedProjectIds: [] as string[], dispatchedToday: 0, lastSummary: null, now }
  it('is idle inside the window when no app has this key as first pick', () => {
    expect(spendDownIdleReasons(active)).toEqual(['no_app'])
  })
  it('is idle when the last tick stopped because auto-fix is off or every report is settled', () => {
    expect(spendDownIdleReasons({
      ...active,
      servedProjectIds: [P1],
      lastSummary: { dispatched: 0, projects: [{ projectId: P1, dispatched: 0, stopped: SPEND_DOWN_STOP_NO_REPORT }], at },
    })).toEqual(['reports_settled'])
    expect(spendDownIdleReasons({
      ...active,
      servedProjectIds: [P1, P2],
      lastSummary: {
        dispatched: 0,
        projects: [
          { projectId: P1, dispatched: 0, stopped: SPEND_DOWN_STOP_AUTOFIX_OFF },
          { projectId: P2, dispatched: 0, stopped: SPEND_DOWN_STOP_NO_REPORT },
        ],
        at,
      },
    })).toEqual(['autofix_off', 'reports_settled'])
  })
  it('is not idle outside the window, after a dispatch today, or when the tick hit a cap', () => {
    expect(spendDownIdleReasons({ ...active, state: 'not_started' })).toBeNull()
    expect(spendDownIdleReasons({ ...active, state: 'expired' })).toBeNull()
    expect(spendDownIdleReasons({ ...active, dispatchedToday: 1 })).toBeNull()
    expect(spendDownIdleReasons({
      ...active,
      servedProjectIds: [P1],
      lastSummary: { dispatched: 0, projects: [{ projectId: P1, dispatched: 0, stopped: 'Three fixes already running' }], at },
    })).toBeNull()
    expect(spendDownIdleReasons({ ...active, servedProjectIds: [P1], lastSummary: null })).toBeNull()
  })
  it('ignores a tick from before today (UTC), or one with no time', () => {
    const settled = { dispatched: 0, projects: [{ projectId: P1, dispatched: 0, stopped: SPEND_DOWN_STOP_NO_REPORT }] }
    expect(spendDownIdleReasons({ ...active, servedProjectIds: [P1], lastSummary: { ...settled, at: '2026-10-04T23:58:00Z' } })).toBeNull()
    expect(spendDownIdleReasons({ ...active, servedProjectIds: [P1], lastSummary: settled })).toBeNull()
  })
})

describe('reportsWithNoRetryVerdict', () => {
  it('settles a report only when its newest attempt carries an agent verdict', () => {
    const out = reportsWithNoRetryVerdict([
      { report_id: 'a', failure_category: 'already_fixed', created_at: '2026-10-20T08:00:00Z' },
      { report_id: 'd', failure_category: 'not_actionable', created_at: '2026-10-20T08:00:00Z' },
      { report_id: 'e', failure_category: 'needs_human', created_at: '2026-10-20T08:00:00Z' },
      { report_id: 'b', failure_category: 'wrong_repo', created_at: '2026-10-20T07:00:00Z' },
      { report_id: 'b', failure_category: null, created_at: '2026-10-20T09:00:00Z' },
      { report_id: 'c', failure_category: 'cursor_api_error', created_at: '2026-10-20T08:00:00Z' },
    ])
    expect([...out].sort()).toEqual(['a', 'd', 'e'])
  })
})

describe('rankSpendDownCandidates', () => {
  it('orders by severity, judge score and a named component, one per group', () => {
    const ranked = rankSpendDownCandidates([
      { id: 'low', severity: 'low', judge_score: 0.9, component: 'a.ts', report_group_id: null, created_at: '2026-10-19' },
      { id: 'crit-dup', severity: 'critical', judge_score: 0.5, component: null, report_group_id: 'g1', created_at: '2026-10-18' },
      { id: 'crit', severity: 'critical', judge_score: 0.6, component: null, report_group_id: 'g1', created_at: '2026-10-19' },
      { id: 'high-comp', severity: 'high', judge_score: 0.8, component: 'src/x.tsx', report_group_id: null, created_at: '2026-10-17' },
    ])
    expect(ranked.map((r) => r.id)).toEqual(['high-comp', 'crit', 'low'])
  })

  it('boosts Sentry or stack evidence by 1.3 without jumping a severity band', () => {
    const same = { severity: 'high', judge_score: 0.5, component: null, report_group_id: null }
    const ranked = rankSpendDownCandidates([
      { ...same, id: 'plain', created_at: '2026-10-20', has_cheap_evidence: false },
      { ...same, id: 'with-stack', created_at: '2026-10-18', has_cheap_evidence: true },
      { ...same, severity: 'critical', id: 'crit', created_at: '2026-10-17' },
    ])
    // Severity weights: high 3 × 1.3 = 3.9, critical 4. Same judge score, so critical still leads.
    expect(ranked.map((r) => r.id)).toEqual(['crit', 'with-stack', 'plain'])
  })
})

describe('reportHasCheapEvidence', () => {
  it('is true for a Sentry origin, link, event, frame path, or console stack', () => {
    expect(reportHasCheapEvidence({})).toBe(false)
    expect(reportHasCheapEvidence({ source: 'widget', sentry_issue_url: '  ' })).toBe(false)
    expect(reportHasCheapEvidence({ source: 'sentry' })).toBe(true)
    expect(reportHasCheapEvidence({ sentry_issue_url: 'https://sentry.io/issues/1' })).toBe(true)
    expect(reportHasCheapEvidence({ sentry_event_id: 'evt' })).toBe(true)
    expect(reportHasCheapEvidence({ custom_metadata: { sentryFrames: ['', ' src/a.ts '] } })).toBe(true)
    expect(reportHasCheapEvidence({ custom_metadata: { sentryFrames: [] } })).toBe(false)
    expect(reportHasCheapEvidence({ console_logs: [{ level: 'error', message: 'nope' }] })).toBe(false)
    expect(reportHasCheapEvidence({ console_logs: [{ stack: '  at submit (src/pay.ts:10:2)' }] })).toBe(true)
  })

  it('copies the flag onto the candidate the worker ranks', () => {
    expect(SPEND_DOWN_CANDIDATE_COLUMNS).toContain('sentry_issue_url')
    expect(SPEND_DOWN_CANDIDATE_COLUMNS).toContain('console_logs')
    const row = spendDownCandidateFromReport({
      id: 'r',
      severity: 'low',
      judge_score: null,
      component: null,
      report_group_id: null,
      created_at: '2026-10-18',
      console_logs: [{ stack: '  at f (src/a.ts:1:1)' }],
    })
    expect(row.has_cheap_evidence).toBe(true)
    expect(row).not.toHaveProperty('console_logs')
  })
})

describe('projectCapacity', () => {
  it('takes the tightest of the key, the 3-running bound and the auto-fix cap', () => {
    expect(projectCapacity({ remainingForKey: 10, openCloudAttempts: 1, autofixDispatchesToday: 0, autofixMaxPerDay: null })).toBe(2)
    expect(projectCapacity({ remainingForKey: 10, openCloudAttempts: 0, autofixDispatchesToday: 2, autofixMaxPerDay: 3 })).toBe(1)
    expect(projectCapacity({ remainingForKey: 10, openCloudAttempts: 1, autofixDispatchesToday: 0, autofixMaxPerDay: null, maxConcurrent: 1 })).toBe(0)
    expect(projectCapacity({ remainingForKey: 10, openCloudAttempts: 0, autofixDispatchesToday: 0, autofixMaxPerDay: null, maxConcurrent: 1 })).toBe(1)
    expect(projectCapacity({ remainingForKey: 1, openCloudAttempts: 0, autofixDispatchesToday: 0, autofixMaxPerDay: 30 })).toBe(1)
    expect(projectCapacity({ remainingForKey: 5, openCloudAttempts: 4, autofixDispatchesToday: 0, autofixMaxPerDay: null })).toBe(0)
  })
})

/**
 * `reports.lane` is a stored generated column (migration 20261130200000), so
 * every real row has it; the fake db does not compute it. Fill it the way the
 * column does (reportLane mirrors the expression), keeping an explicit value.
 * Each report also has a confidence unless the test says otherwise, so its kind of
 * report is read as a check's or a model's diagnosis (ADR 0134), and a source: a report
 * from the app's public widget waits for the team (ADR 0075).
 */
function withLane(tables: Record<string, unknown[]>): Record<string, unknown[]> {
  const reports = tables.reports as Array<Record<string, unknown>> | undefined
  if (!reports) return tables
  return { ...tables, reports: reports.map((r) => ({ lane: reportLane(r as never), confidence: 0.9, source: 'sentry', ...r })) }
}

function seed(extra: Record<string, unknown[]> = {}, opts: NonNullable<Parameters<typeof makeFakeDb>[1]> = {}) {
  return makeFakeDb(
    withLane({
      fix_outcome_strata: CERTIFIED_KINDS,
      projects: [
        { id: P1, organization_id: ORG },
        { id: P2, organization_id: ORG },
      ],
      project_settings: [
        { project_id: P1, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30 },
        { project_id: P2, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30 },
      ],
      project_repos: [{ project_id: P1 }, { project_id: P2 }],
      byok_keys: [
        { ...key(), vault_secret_id: 'v', priority: 100, test_status: 'ok' },
        { id: 'own', provider_slug: 'cursor', status: 'active', test_status: 'ok', priority: 100, project_id: P2, organization_id: null },
      ],
      reports: [
        { id: 'r1', project_id: P1, status: 'classified', severity: 'high', judge_score: 0.8, component: 'a.ts', report_group_id: null, created_at: '2026-10-19T00:00:00Z' },
        { id: 'r2', project_id: P1, status: 'classified', severity: 'medium', judge_score: 0.7, component: null, report_group_id: null, created_at: '2026-10-18T00:00:00Z' },
        { id: 'r3', project_id: P1, status: 'fixed', severity: 'critical', judge_score: 0.9, component: 'b.ts', report_group_id: null, created_at: '2026-10-19T00:00:00Z' },
        { id: 'r4', project_id: P1, status: 'classified', severity: 'critical', judge_score: 0.9, component: 'c.ts', report_group_id: null, created_at: '2026-10-19T00:00:00Z' },
        { id: 'p2r', project_id: P2, status: 'classified', severity: 'critical', judge_score: 0.9, component: 'd.ts', report_group_id: null, created_at: '2026-10-19T00:00:00Z' },
      ],
      fix_dispatch_jobs: [{ id: 'old', project_id: P1, report_id: 'r4', status: 'failed', created_at: '2026-10-17T00:00:00Z', dispatch_metadata: {} }],
      fix_attempts: [],
      ...extra,
    }) as never,
    { autoId: true, ...opts },
  )
}

const allowAll = async () => ({ allowed: true, dispatchesToday: 0, maxDispatchesPerDay: 30 }) as never
/** The stop-loss suites seed historical fix PRs as yield evidence; the open-PR brake is tested on its own. */
const noPrBrake = async () => ({ allowed: true }) as const

describe('runSpendDownForKey', () => {
  describe('health gate (ADR 0054, Proposed): observe changes nothing, enforce only withholds', () => {
    const noAgent = fromSetupGap(autofixKeyGap({ projectId: P1, dispatcher: { autofixOn: true, server: { agentKeys: 0, offKeys: 0 } } }), NOW.toISOString())
    const followupsOnly = fromSetupGap(followupKeyGap({ projectId: P1, settings: { enabled: true, offReason: null, keyId: 'x' }, keyStatus: null }), NOW.toISOString())
    const unknown = fromSetupGap(followupKeyGap({ projectId: P1, settings: null }), NOW.toISOString())
    const gate = (mode: 'observe' | 'enforce', checks: typeof noAgent[]) =>
      createHealthGate(makeFakeDb() as never, 'spend-down', { readMode: async () => mode, loadChecks: async (_db, pid) => checks.filter((c) => c.projectId === pid), record: async () => {}, now: () => NOW })
    const run = async (healthGate?: Awaited<ReturnType<typeof gate>>) => {
      const calls: Array<Record<string, unknown>> = []
      const summary = await worker.runSpendDownForKey(seed() as never, key(), {
        now: NOW,
        checkBudget: allowAll,
        dispatch: async (input) => (calls.push(input as never), { ok: true }),
        ...(healthGate ? { healthGate } : {}),
      })
      return { calls, summary }
    }

    it('observe: byte-for-byte the same dispatches and summary as with the gate off', async () => {
      const off = await run()
      const observe = await run(await gate('observe', [noAgent]))
      expect(off.calls.length).toBeGreaterThan(0)
      expect(JSON.stringify(observe.calls)).toBe(JSON.stringify(off.calls))
      expect(JSON.stringify(observe.summary)).toBe(JSON.stringify(off.summary))
    })

    it('enforce: the paused app gets no dispatch and says why; unrelated or unknown checks change nothing', async () => {
      const off = await run()
      const enforce = await run(await gate('enforce', [noAgent]))
      expect(enforce.calls).toEqual([])
      expect(enforce.summary.projects.find((p) => p.projectId === P1)).toMatchObject({ dispatched: 0, healthPaused: true, stopped: expect.stringContaining('Paused until this is fixed: No Cursor key can start fixes. Auto-fix is on, but no Cursor key can start an agent, so automatic fixes are stopped.') })
      // The reason names what to fix once; it never says the pause twice ("Paused … Automatic fixes are stopped").
      expect(enforce.summary.projects.find((p) => p.projectId === P1)?.stopped).not.toMatch(/Paused until this is fixed: Automatic fixes are stopped/)
      const other = await run(await gate('enforce', [followupsOnly, unknown]))
      expect(JSON.stringify(other.calls)).toBe(JSON.stringify(off.calls))
    })
  })

  it("ADR 0109: dispatches nothing while the key's account is at its cap, and says why", async () => {
    const calls: Array<Record<string, unknown>> = []
    const full = { at: '2026-10-20T08:55:00Z', first: 99, other: 99, total: null, resetAt: '2026-10-25T00:00:00Z', onDemand: null, firstModels: null, plan: null, prev: null }
    const summary = await worker.runSpendDownForKey(seed() as never, key({ usage_reading: full }), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => (calls.push(input as never), { ok: true }),
    })
    expect(calls).toEqual([])
    expect(summary).toMatchObject({ state: 'active', remainingToday: 0, pace: { state: 'at_cap', why: expect.stringMatching(/used 99% of its plan/) } })
    // The same key with room dispatches as before.
    const room = await worker.runSpendDownForKey(seed() as never, key({ usage_reading: { ...full, first: 20, other: 20 } }), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => (calls.push(input as never), { ok: true }),
    })
    expect(room.pace).toBeUndefined()
    expect(calls.length).toBeGreaterThan(0)
  })

  it('dispatches the best open reports of the apps the key serves, as automatic cursor_cloud fixes', async () => {
    const db = seed()
    const calls: Array<Record<string, unknown>> = []
    const summary = await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    // r4 was dispatched 3 days ago (cooldown), r3 is fixed, P2 has its own key.
    expect(calls.map((c) => c.reportId)).toEqual(['r1', 'r2'])
    expect(calls[0]).toMatchObject({
      projectId: P1,
      trigger: 'automatic',
      skipMembershipCheck: true,
      metadata: {
        source: 'spend_down',
        agent_override: 'cursor_cloud',
        spend_down_key_id: 'k1',
        model_override: 'grok-4.7?reasoning_effort=xhigh&context=500k',
      },
    })
    expect(summary).toMatchObject({ state: 'active', dispatched: 2, remainingToday: 8 })
  })

  it('ADR 0140: on an app with the role router, sends no model, only the payer and its chosen pool', async () => {
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(seed() as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      routerOn: async () => true,
      dispatch: async (input) => (calls.push(input as never), { ok: true }),
    })
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) {
      const meta = c.metadata as Record<string, unknown>
      expect(meta).not.toHaveProperty('model_override')
      expect(meta).toMatchObject({ spend_down_key_id: 'k1' })
      expect(['first', 'other']).toContain(meta.spend_down_pool)
    }
  })

  // ADR 0075 §7: dispatch refuses an unpromoted Signal (SIGNAL_NOT_PROMOTED),
  // so spend-down must not spend a slot on one.
  it('never dispatches a Signal, only a Signal a person promoted to a bug', async () => {
    const row = { project_id: P1, status: 'classified', severity: 'critical', judge_score: 0.9, report_group_id: null, source: 'code_audit', confidence: 0.95 }
    const db = seed({
      reports: [
        { ...row, id: 'signal', component: 's.ts', created_at: '2026-10-19T00:00:00Z' },
        { ...row, id: 'promoted', component: 'p.ts', created_at: '2026-10-18T00:00:00Z', signal_promoted_at: '2026-10-18T01:00:00Z' },
      ],
      fix_dispatch_jobs: [],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['promoted'])
  })

  // 2026-12-05: a widget report gets no pass. ADR 0134: a report no model read, one Stage 2 called
  // ambiguous, or one that says some content is wrong (a price, a translation…) waits for a person.
  it('never dispatches a report no model read, an ambiguous one, or a content claim', async () => {
    const row = { project_id: P1, status: 'classified', severity: 'high', judge_score: 0.9, report_group_id: null, source: 'api' }
    const db = seed({
      reports: [
        { ...row, id: 'unsure', component: 'u.ts', created_at: '2026-10-19T00:00:00Z', confidence: 0.4, stage2_model: 'claude', stage2_confidence: 0.4 },
        { ...row, id: 'unknown', component: 'k.ts', created_at: '2026-10-19T00:00:00Z', confidence: 0.4, stage1_model: 'heuristic' },
        // stage2_content_claim is the select's alias of stage2_analysis->>contentClaim (the fake db returns whole rows).
        { ...row, id: 'price', component: 'p.ts', created_at: '2026-10-19T00:00:00Z', stage2_content_claim: 'price' },
        { ...row, id: 'hours', component: 'h.ts', created_at: '2026-10-19T00:00:00Z', summary: 'The opening hours on the shop page are wrong.' },
        { ...row, id: 'sure', component: 's.ts', created_at: '2026-10-18T00:00:00Z', confidence: 0.9 },
      ],
      fix_dispatch_jobs: [],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['sure'])
  })

  // ADR 0095 (2026-12-04): a security finding a person set for later waits for its day.
  it('never dispatches a security finding set for later until its day', async () => {
    const row = { project_id: P1, status: 'classified', severity: 'high', judge_score: 0.9, report_group_id: null, source: 'security_check', confidence: 1 }
    const db = seed({
      reports: [
        { ...row, id: 'later', component: 'database', created_at: '2026-10-19T00:00:00Z', custom_metadata: { security_check: { later: { until: '2026-11-01', reason: 'after adoption' } } } },
        { ...row, id: 'due', component: 'database', created_at: '2026-10-18T00:00:00Z', custom_metadata: { security_check: { later: { until: '2026-10-20', reason: 'was due today' } } } },
      ],
      fix_dispatch_jobs: [],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['due'])
  })

  it('never picks the report of an upkeep run (ADR 0161)', async () => {
    const row = { project_id: P1, status: 'classified', severity: 'high', judge_score: 0.9, report_group_id: null, source: 'security_check', confidence: 1, component: 'database', custom_metadata: {} }
    const db = seed({
      reports: [{ ...row, id: 'upkeep', created_at: '2026-10-19T00:00:00Z' }, { ...row, id: 'plain', created_at: '2026-10-18T00:00:00Z' }],
      fix_dispatch_jobs: [],
      skill_runs: [{ id: 'upkeep', kind: 'upkeep' }],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['plain'])
  })

  // ADR 0095 (2026-12-04): keeping or removing each live-only object is the person's call.
  it('never dispatches a "made outside your migrations" finding', async () => {
    const row = { project_id: P1, status: 'classified', severity: 'high', judge_score: 0.9, report_group_id: null, source: 'security_check', confidence: 1, component: 'database' }
    const db = seed({
      reports: [
        { ...row, id: 'drift', created_at: '2026-10-19T00:00:00Z', custom_metadata: { security_check: { person_only: true } } },
        { ...row, id: 'plain', created_at: '2026-10-18T00:00:00Z', custom_metadata: {} },
      ],
      fix_dispatch_jobs: [],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['plain'])
  })

  it('dispatches a stacked or Sentry report ahead of an otherwise equal newer one', async () => {
    const base = {
      project_id: P1,
      status: 'classified',
      severity: 'high',
      judge_score: 0.8,
      component: 'a.ts',
      report_group_id: null,
      source: 'api',
    }
    const db = seed({
      reports: [
        { ...base, id: 'newer', created_at: '2026-10-19T00:00:00Z' },
        {
          ...base,
          id: 'stacked',
          created_at: '2026-10-18T00:00:00Z',
          console_logs: [{ level: 'error', stack: '  at submit (src/pay.ts:10:2)' }],
        },
        {
          ...base,
          id: 'sentry',
          created_at: '2026-10-17T00:00:00Z',
          sentry_issue_url: 'https://acme.sentry.io/issues/1/',
        },
      ],
      fix_dispatch_jobs: [],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['stacked', 'sentry', 'newer'])
  })

  it('picks a report again on the next tick when the pinned key could not run it', async () => {
    const recent = new Date(NOW.getTime() - 5 * 60_000).toISOString()
    const limit = 'Cursor API 400 usage_limit_exceeded: On-demand usage is required.'
    const unusable = 'Spend-down Cursor key is not usable for this app.'
    const row = (id: string, severity: string, createdAt: string) => ({
      id, project_id: P1, status: 'classified', severity, judge_score: 0.8, component: `${id}.ts`, report_group_id: null, created_at: createdAt,
    })
    const db = seed({
      reports: [
        row('limited', 'high', '2026-10-19T00:00:00Z'),
        row('unusable', 'medium', '2026-10-18T00:00:00Z'),
        row('other', 'low', '2026-10-17T00:00:00Z'),
      ],
      fix_dispatch_jobs: [
        { id: 'd-lim', project_id: P1, report_id: 'limited', status: 'failed', created_at: recent, dispatch_metadata: { spend_down_key_id: 'ayako' } },
        { id: 'd-un', project_id: P1, report_id: 'unusable', status: 'failed', created_at: recent, dispatch_metadata: { spend_down_key_id: 'ayako' } },
        { id: 'd-other', project_id: P1, report_id: 'other', status: 'failed', created_at: recent, dispatch_metadata: {} },
      ],
      fix_attempts: [
        { id: 'a-lim', project_id: P1, report_id: 'limited', status: 'failed', failure_category: 'cursor_api_error', error: limit, created_at: recent },
        { id: 'a-un', project_id: P1, report_id: 'unusable', status: 'failed', failure_category: 'cursor_api_error', error: unusable, created_at: recent },
        { id: 'a-other', project_id: P1, report_id: 'other', status: 'failed', failure_category: 'unknown', error: 'boom', created_at: recent },
      ],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (input) => {
        calls.push(input as never)
        return { ok: true }
      },
    })
    expect(calls.map((c) => c.reportId)).toEqual(['limited', 'unusable'])
    expect(calls[0].metadata).toMatchObject({ spend_down_key_id: 'k1' })
  })

  // 2026-12-13: a held widget report was sent every tick for 15 hours and skipped by fix-worker each time.
  it('never picks a public-widget report (fix-worker would skip it)', async () => {
    const row = (id: string, source: string | null) => ({
      id, project_id: P1, status: 'classified', severity: 'high', judge_score: 0.8, component: `${id}.ts`, report_group_id: null, created_at: '2026-10-19T00:00:00Z', source,
    })
    const reports = [row('widget', 'widget'), row('nosource', null), row('audit', 'api')]
    const db = seed({ reports, fix_dispatch_jobs: [] })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
    expect(calls.map((c) => c.reportId)).toEqual(['audit'])
  })

  it('does not retry a report whose dispatch fix-worker skipped in the last 6 hours, on any path', async () => {
    const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
    const limit = 'Cursor API 400 usage_limit_exceeded: On-demand usage is required.'
    const row = (id: string) => ({ id, project_id: P1, status: 'classified', severity: 'high', judge_score: 0.8, component: `${id}.ts`, report_group_id: null, created_at: '2026-10-19T00:00:00Z' })
    const db = seed({
      reports: [row('fresh-skip'), row('old-skip')],
      fix_dispatch_jobs: [
        { id: 'j1', project_id: P1, report_id: 'fresh-skip', status: 'failed', created_at: at(120), dispatch_metadata: { spend_down_key_id: 'k1' } },
        { id: 'j2', project_id: P1, report_id: 'fresh-skip', status: 'skipped', created_at: at(60), dispatch_metadata: { spend_down_key_id: 'k1' } },
        { id: 'j3', project_id: P1, report_id: 'old-skip', status: 'skipped', created_at: at(7 * 60), dispatch_metadata: { spend_down_key_id: 'k1' } },
        { id: 'j4', project_id: P1, report_id: 'old-skip', status: 'failed', created_at: at(30), dispatch_metadata: { spend_down_key_id: 'k1' } },
      ],
      fix_attempts: [
        { id: 'a1', project_id: P1, report_id: 'fresh-skip', status: 'failed', failure_category: 'cursor_api_error', error: limit, created_at: at(120) },
        { id: 'a2', project_id: P1, report_id: 'old-skip', status: 'failed', failure_category: 'cursor_api_error', error: limit, created_at: at(30) },
      ],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
    expect(calls.map((c) => c.reportId)).toEqual(['old-skip'])
  })

  it('an app that dispatched nothing says why: the first refusal, not a blank reason', async () => {
    const floor = 'Diagnosed, not drafted: few fixes Mushi drafted on its own for ai_scan reports shipped.'
    const summary = await worker.runSpendDownForKey(seed() as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async () => ({ ok: false, code: 'READY_TO_DRAFT', brake: 'source_floor', message: floor }),
    })
    expect(summary.projects.find((p) => p.projectId === P1)).toMatchObject({ dispatched: 0, stopped: floor })
  })

  // 2026-12-17: the owner's reading time is judged per report, by its risk. One that waits used to end
  // the app's turn, so a low-risk fix further down never started.
  it('skips a report that waits for the owner and starts the next one that does not', async () => {
    const waiting = 'Waiting for your time: at least 2 hours of fixes already wait for you to read.'
    const row = (id: string, severity: string) => ({ id, project_id: P1, status: 'classified', severity, judge_score: 0.8, component: `${id}.ts`, report_group_id: null, created_at: '2026-10-19T00:00:00Z' })
    const asked: string[][] = []
    const sent: string[] = []
    const summary = await worker.runSpendDownForKey(seed({ reports: [row('payments', 'critical'), row('copy', 'low')], fix_dispatch_jobs: [] }) as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      attentionWaits: async (_db, _pid, ids) => (asked.push(ids), { payments: waiting }),
      dispatch: async (i) => (sent.push(i.reportId), { ok: true }),
    })
    expect(asked[0]).toEqual(['payments', 'copy'])
    expect(sent).toEqual(['copy'])
    expect(summary.projects.find((p) => p.projectId === P1)).toMatchObject({ dispatched: 1 })
  })

  it('when every report waits for the owner it sends none and says why', async () => {
    const waiting = 'Waiting for your time: at least 2 hours of fixes already wait for you to read, against your 1 hour a week.'
    let calls = 0
    const summary = await worker.runSpendDownForKey(seed() as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      attentionWaits: async (_db, _pid, ids) => Object.fromEntries(ids.map((id) => [id, waiting])),
      dispatch: async () => (calls++, { ok: true }),
    })
    expect(summary.projects.find((p) => p.projectId === P1)).toMatchObject({ dispatched: 0, stopped: waiting })
    expect(calls).toBe(0)
  })

  // 2026-12-14: a report past its automatic fix budget was sent and fix-worker skipped it ("Needs you").
  it('never picks a report whose automatic fix budget is spent', async () => {
    const row = (id: string, severity: string) => ({ id, project_id: P1, status: 'classified', severity, judge_score: 0.8, component: `${id}.ts`, report_group_id: null, created_at: '2026-10-19T00:00:00Z' })
    const old = '2026-09-01T00:00:00Z'
    const db = seed({
      reports: [row('spent', 'critical'), row('fresh', 'low')],
      fix_dispatch_jobs: [],
      fix_attempts: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, project_id: P1, report_id: 'spent', status: 'failed', failure_category: 'unknown', error: 'boom', created_at: old })),
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
    expect(calls.map((c) => c.reportId)).toEqual(['fresh'])
  })

  it('skips a report a local worker holds, until its lease runs out (ADR 0048)', async () => {
    const claim = (id: string, leaseUntil: string) => ({ id, report_id: 'r1', project_id: P1, status: 'active', lease_until: leaseUntil })
    const run = async (db: ReturnType<typeof seed>) => {
      const calls: Array<Record<string, unknown>> = []
      await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
      return calls.map((c) => c.reportId)
    }
    expect(await run(seed({ work_claims: [claim('held', '2026-10-20T09:30:00Z')] }))).toEqual(['r2'])
    // A dead worker's lease that ran out blocks nobody, even before anything marks it expired.
    expect(await run(seed({ work_claims: [claim('stale', '2026-10-20T08:00:00Z')] }))).toEqual(['r1', 'r2'])
  })

  describe('a report waiting in a local lane\'s queue (P3)', () => {
    const run = async (db: ReturnType<typeof seed>) => {
      const calls: Array<Record<string, unknown>> = []
      await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
      return calls.map((c) => c.reportId)
    }
    const fresh = new Date(NOW.getTime() - 3_600_000).toISOString()
    const queued = (over: { mode?: string; revoked_at?: string | null; last_heartbeat_at?: string; source?: string } = {}) => {
      const db = seed({
        work_queue: [{ id: 'w1', lane_id: 'lane-1', project_id: P1, report_id: 'r1', position: 0, source: 'console' }],
        work_lanes: [{ id: 'lane-1', host_id: 'host-1', project_id: P1, mode: over.mode ?? 'fix' }],
        work_hosts: [{ id: 'host-1', revoked_at: over.revoked_at ?? null, last_heartbeat_at: over.last_heartbeat_at ?? fresh }],
      })
      if (over.source) for (const r of db.table('reports')) if (r.id === 'r1') r.source = over.source
      return db
    }

    it('is left to a live fix lane, and a skill-run round to a live skill lane', async () => {
      expect(await run(queued())).toEqual(['r2'])
      expect(await run(queued({ mode: 'skill', source: 'skill_run' }))).toEqual(['r2'])
    })

    it('is never stranded: a revoked or silent machine, a lane that reads no queue, or a bug report in a skill lane reserves nothing', async () => {
      expect(await run(queued({ revoked_at: '2026-10-19T00:00:00Z' }))).toEqual(['r1', 'r2'])
      expect(await run(queued({ last_heartbeat_at: new Date(NOW.getTime() - 25 * 3_600_000).toISOString() }))).toEqual(['r1', 'r2'])
      for (const mode of ['conflicts', 'audit', 'followups']) expect(await run(queued({ mode })), mode).toEqual(['r1', 'r2'])
      expect(await run(queued({ mode: 'skill' }))).toEqual(['r1', 'r2'])
      // A queue row whose lane is gone reserves nothing either.
      const orphan = seed({ work_queue: [{ id: 'w1', lane_id: 'gone', project_id: P1, report_id: 'r1', position: 0, source: 'console' }] })
      expect(await run(orphan)).toEqual(['r1', 'r2'])
    })

    it('an unreadable queue skips the app this tick instead of dispatching blind', async () => {
      const blind: Array<Record<string, unknown>> = []
      await worker.runSpendDownForKey(seed({}, { failRead: (t: string) => (t === 'work_queue' ? 'connection reset' : null) }) as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (blind.push(i as never), { ok: true }) })
      expect(blind).toEqual([])
    })
  })

  it('skips the app for the tick when the leases cannot be read, and goes on when the table is not there yet', async () => {
    const run = async (failRead: (t: string) => string | { code: string; message: string } | null) => {
      const calls: Array<Record<string, unknown>> = []
      await worker.runSpendDownForKey(seed({}, { failRead }) as never, key(), { now: NOW, checkBudget: allowAll, dispatch: async (i) => (calls.push(i as never), { ok: true }) })
      return calls.map((c) => c.reportId)
    }
    expect(await run((t) => (t === 'work_claims' ? 'connection reset' : null))).toEqual([])
    expect(await run((t) => (t === 'work_claims' ? { code: '42P01', message: 'relation "work_claims" does not exist' } : null))).toEqual(['r1', 'r2'])
  })

  it('never picks a report whose last run the agent settled as already fixed or wrong repo', async () => {
    const db = seed({
      fix_attempts: [{ id: 'fa', project_id: P1, report_id: 'r1', agent: 'cursor_cloud', status: 'failed', failure_category: 'already_fixed', created_at: '2026-10-01T00:00:00Z' }],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (i) => (calls.push(i as never), { ok: true }),
    })
    expect(calls.map((c) => c.reportId)).toEqual(['r2'])
  })

  it('stops at the daily limit, counting what it already started today', async () => {
    const db = seed({
      fix_dispatch_jobs: [
        { id: 'd1', project_id: P1, report_id: 'x', status: 'running', created_at: '2026-10-20T01:00:00Z', dispatch_metadata: { spend_down_key_id: 'k1' } },
      ],
    })
    const calls: unknown[] = []
    const summary = await worker.runSpendDownForKey(db as never, key({ spend_down_daily_limit: 2 }), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (i) => (calls.push(i), { ok: true }),
    })
    expect(calls).toHaveLength(1)
    expect(summary).toMatchObject({ dispatchedToday: 2, remainingToday: 0 })
  })

  it('2026-12-16: a job fix-worker skipped does not use the daily limit (38 skipped + 22 done: 60 − 22 left)', async () => {
    const jobs = [
      ...Array.from({ length: 38 }, (_, i) => ({ id: `s${i}`, project_id: P1, report_id: `x${i}`, status: 'skipped', created_at: '2026-10-20T05:00:00Z', dispatch_metadata: { spend_down_key_id: 'k1' } })),
      ...Array.from({ length: 22 }, (_, i) => ({ id: `c${i}`, project_id: P1, report_id: `y${i}`, status: 'completed', created_at: '2026-10-20T03:00:00Z', dispatch_metadata: { spend_down_key_id: 'k1' } })),
    ]
    expect(await keyDispatchesToday(seed({ fix_dispatch_jobs: jobs }) as never, 'k1', NOW)).toBe(22)
    const summary = await worker.runSpendDownForKey(seed({ fix_dispatch_jobs: jobs }) as never, key({ spend_down_daily_limit: 60 }), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async () => ({ ok: true }),
    })
    expect(summary.dispatchedToday).toBe(22 + summary.dispatched)
    expect(summary.remainingToday).toBe(60 - 22 - summary.dispatched)
  })

  it('2026-12-16: the open-PR brake is read first, so a refused app gets no job and uses no count', async () => {
    const calls: unknown[] = []
    const reason = 'Skipped: 5 Mushi Mushi fixes are waiting for review; review those first.'
    const summary = await worker.runSpendDownForKey(seed() as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      openPrBrake: async (_db, pid) => (pid === P1 ? { allowed: false, brake: 'open_pr_cap', reason } : { allowed: true }),
      dispatch: async (i) => (calls.push(i), { ok: true }),
    })
    expect(calls).toEqual([])
    expect(summary).toMatchObject({ dispatched: 0, dispatchedToday: 0, remainingToday: 10 })
    expect(summary.projects.find((p) => p.projectId === P1)).toMatchObject({ dispatched: 0, stopped: reason })
  })

  it('the open-PR brake read: below the cap allows; at the cap refuses with fix-worker\'s words; an unreadable count refuses', async () => {
    const open = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, project_id: P1, pr_url: `https://github.com/o/r/pull/${i + 1}`, pr_number: i + 1, pr_state: 'open', merged_at: null, status: 'completed' }))
    expect(await openPrBrake(seed({ fix_attempts: open(2) }) as never, P1)).toEqual({ allowed: true })
    const capped = await openPrBrake(seed({ fix_attempts: open(5) }) as never, P1)
    expect(capped).toMatchObject({ allowed: false, brake: 'open_pr_cap', reason: expect.stringMatching(/^Skipped: 5 Mushi Mushi fixes are waiting for review/) })
    const broken = await openPrBrake(seed({}, { failRead: (t) => (t === 'fix_attempts' ? 'down' : null) }) as never, P1)
    expect(broken).toMatchObject({ allowed: false, brake: 'open_pr_cap' })
  })

  it('respects the auto-fix cap and the 3-running bound', async () => {
    const capped = await worker.runSpendDownForKey(seed() as never, key(), {
      now: NOW,
      checkBudget: async () => ({ allowed: false, reason: 'Daily auto-fix dispatch quota reached (3/3).' }) as never,
      dispatch: async () => ({ ok: true }),
    })
    expect(capped.dispatched).toBe(0)
    expect(capped.projects[0]).toMatchObject({ projectId: P1, stopped: expect.stringContaining('quota') })

    const running = Array.from({ length: 3 }, (_, i) => ({ id: `a${i}`, project_id: P1, agent: 'cursor_cloud', status: 'running' }))
    const busy = await worker.runSpendDownForKey(seed({ fix_attempts: running }) as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async () => ({ ok: true }),
    })
    expect(busy.dispatched).toBe(0)
    expect(busy.projects[0].stopped).toBe('3 running already (the app\'s limit)')
  })

  it('does nothing outside the window', async () => {
    const dispatch = vi.fn(async () => ({ ok: true }))
    const s = await worker.runSpendDownForKey(seed() as never, key({ credits_expire_at: '2027-01-01T00:00:00Z' }), { now: NOW, dispatch })
    expect(s.state).toBe('not_started')
    expect(dispatch).not.toHaveBeenCalled()
  })
})

describe('runSpendDownForKey and legacy keys', () => {
  it("skips an app whose legacy Integrations key comes before the shared key (ADR 0023)", async () => {
    const db = seed({
      project_settings: [
        { project_id: P1, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30, cursor_api_key_ref: 'vault://legacy' },
        { project_id: P2, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30 },
      ],
      byok_keys: [{ ...key(), vault_secret_id: 'v', priority: 100, test_status: 'ok' }],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (i) => (calls.push(i as never), { ok: true }),
      // Cursor still takes the Integrations key.
      legacyKeyAlive: async () => true,
    })
    expect(calls.map((c) => c.projectId)).toEqual([P2])
  })

  it('counts an app whose Integrations key Cursor refuses: dispatch skips that key, so the shared key pays there', async () => {
    const db = seed({
      project_settings: [
        { project_id: P1, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30, cursor_api_key_ref: 'vault://legacy' },
        { project_id: P2, autofix_enabled: true, autofix_mode: 'confident', autofix_max_dispatches_per_day: 30 },
      ],
      byok_keys: [{ ...key(), vault_secret_id: 'v', priority: 100, test_status: 'ok' }],
    })
    const calls: Array<Record<string, unknown>> = []
    await worker.runSpendDownForKey(db as never, key(), {
      now: NOW,
      checkBudget: allowAll,
      dispatch: async (i) => (calls.push(i as never), { ok: true }),
      legacyKeyAlive: async () => false,
    })
    expect([...new Set(calls.map((c) => c.projectId))].sort()).toEqual([P1, P2].sort())
  })

  it('cursorLegacyKeyAlive: dead only on a refusal or an empty vault entry; read again after 15 minutes', async () => {
    const { cursorLegacyKeyAlive } = await import('../../supabase/functions/_shared/spend-down-db.ts')
    const vault = (value: string | null) => ({ rpc: async () => ({ data: value, error: null }) }) as never
    const answering = (status: number) => vi.fn(async () => new Response('{}', { status }))
    const t0 = Date.parse('2026-12-02T00:00:00Z')
    expect(await cursorLegacyKeyAlive(vault('crsr_dead'), 'vault://a1', { fetchFn: answering(401) as never, nowMs: t0 })).toBe(false)
    expect(await cursorLegacyKeyAlive(vault('crsr_gone'), 'vault://a2', { fetchFn: answering(403) as never, nowMs: t0 })).toBe(false)
    expect(await cursorLegacyKeyAlive(vault('crsr_ok'), 'vault://a3', { fetchFn: answering(200) as never, nowMs: t0 })).toBe(true)
    expect(await cursorLegacyKeyAlive(vault('crsr_busy'), 'vault://a4', { fetchFn: answering(429) as never, nowMs: t0 })).toBe(true)
    const offline = vi.fn(async () => { throw new Error('network down') })
    expect(await cursorLegacyKeyAlive(vault('crsr_x'), 'vault://a5', { fetchFn: offline as never, nowMs: t0 })).toBe(true)
    expect(await cursorLegacyKeyAlive(vault(null), 'vault://a6', { fetchFn: answering(200) as never, nowMs: t0 })).toBe(false)
    // The vault could not be read: the key still counts, as before this check, and Cursor is not asked.
    const unread = { rpc: async () => ({ data: null, error: { message: 'vault down' } }) } as never
    const notAsked = answering(401)
    expect(await cursorLegacyKeyAlive(unread, 'vault://a7', { fetchFn: notAsked as never, nowMs: t0 })).toBe(true)
    expect(notAsked).not.toHaveBeenCalled()
    // Cached: the same ref is not asked again within 15 minutes, and is after.
    const again = answering(200)
    expect(await cursorLegacyKeyAlive(vault('crsr_dead'), 'vault://a1', { fetchFn: again as never, nowMs: t0 + 60_000 })).toBe(false)
    expect(again).not.toHaveBeenCalled()
    expect(await cursorLegacyKeyAlive(vault('crsr_dead'), 'vault://a1', { fetchFn: again as never, nowMs: t0 + 16 * 60_000 })).toBe(true)
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('runSpendDown', () => {
  it('runs every enabled Cursor key and stores its summary on the key', async () => {
    const db = seed()
    const out = await worker.runSpendDown(db as never, { now: NOW, checkBudget: allowAll, dispatch: async () => ({ ok: true }) })
    expect(out).toHaveLength(1)
    const stored = db.table('byok_keys').find((k: Record<string, unknown>) => k.id === 'k1') as Record<string, unknown>
    expect(stored.spend_down_last_run_at).toBe(NOW.toISOString())
    expect((stored.spend_down_last_summary as { dispatched: number }).dispatched).toBe(2)
  })
})

describe('spendDownDispatchMetadata', () => {
  it('leaves the model to the app default when the key has none', () => {
    const key = { id: 'k', spend_down_model: null }
    expect(spendDownDispatchMetadata(key).spend_down_key_id).toBe(key.id)
    expect(spendDownDispatchMetadata(key)).toEqual({
      source: 'spend_down',
      agent_override: 'cursor_cloud',
      spend_down_key_id: 'k',
    })
  })

  it('ADR 0140: with the role router on, names the payer and the pool and no model; off, the key model as before', () => {
    const key = { id: 'k', spend_down_model: 'grok-4.7?reasoning_effort=high' }
    const routed = spendDownDispatchMetadata(key, { routedPool: 'other' })
    expect(routed).not.toHaveProperty('model_override')
    expect(routed).toMatchObject({ spend_down_key_id: 'k', spend_down_pool: 'other' })
    expect(spendDownDispatchMetadata(key, { routedPool: null })).toMatchObject({ model_override: 'grok-4.7?reasoning_effort=high' })
    expect(spendDownDispatchMetadata(key)).not.toHaveProperty('spend_down_pool')
  })
})

describe('stop-loss constants', () => {
  it('are the documented values', () => {
    expect(SPEND_DOWN_SAMPLE_MAX_AGE_DAYS).toBe(14)
    expect(SPEND_DOWN_YIELD_WINDOW).toBe(40)
    expect(SPEND_DOWN_MIN_SAMPLES).toBe(20)
    expect(SPEND_DOWN_WILSON_Z).toBe(1.645)
    expect([SPEND_DOWN_MIN_MERGE_RATE, SPEND_DOWN_MAX_HOLD_RATE, SPEND_DOWN_MAX_NO_PR_SHARE]).toEqual([0.2, 0.35, 0.5])
    expect([SPEND_DOWN_RESUME_MERGE_RATE, SPEND_DOWN_RESUME_HOLD_RATE, SPEND_DOWN_RESUME_NO_PR_SHARE]).toEqual([0.25, 0.3, 0.45])
    expect([SPEND_DOWN_PROBES_PER_DAY, SPEND_DOWN_PROBE_RECOVERY]).toEqual([1, 2])
  })
})

describe('wilsonInterval (one-sided 95%)', () => {
  it('separates 1 in 20 from 2 in 20 at the 20% line', () => {
    expect(wilsonInterval(1, 20).upper).toBeLessThan(0.2)
    expect(wilsonInterval(1, 20).upper).toBeCloseTo(0.196, 3)
    expect(wilsonInterval(2, 20).upper).toBeGreaterThan(0.2)
    expect(wilsonInterval(0, 0)).toEqual({ lower: 0, upper: 1 })
  })
})

const T0 = Date.parse('2026-10-19T00:00:00Z')
/**
 * Runs newest first, one minute apart: `reviews` lists PR verdicts, `noPr`
 * no-PR verdict runs, `other` other failures, `inFlight` open runs.
 */
function sample(spec: {
  merge?: number
  hold?: number
  fixFirst?: number
  noPr?: number
  other?: number
  inFlight?: number
  probe?: boolean
  startMin?: number
}): SpendDownYieldRun[] {
  const out: SpendDownYieldRun[] = []
  let i = spec.startMin ?? 0
  const push = (outcome: SpendDownYieldRun['outcome'], verdict: string | null) => {
    const at = new Date(T0 - i++ * 60_000).toISOString()
    out.push({ at, outcome, verdict, reviewedAt: verdict ? at : null, probe: spec.probe ?? false })
  }
  for (let n = 0; n < (spec.inFlight ?? 0); n++) push('in_flight', null)
  for (let n = 0; n < (spec.merge ?? 0); n++) push('pr_opened', 'merge')
  for (let n = 0; n < (spec.hold ?? 0); n++) push('pr_opened', 'hold')
  for (let n = 0; n < (spec.fixFirst ?? 0); n++) push('pr_opened', 'fix_first')
  for (let n = 0; n < (spec.noPr ?? 0); n++) push('no_pr_verdict', null)
  for (let n = 0; n < (spec.other ?? 0); n++) push('other_failure', null)
  return out
}
const PAUSED: SpendDownPauseState = { paused: true, pausedAt: '2026-10-19T12:00:00.000Z' }
const AT = new Date('2026-10-20T09:00:00Z')

describe('spendDownStopLoss: entry', () => {
  it('does NOT pause an average app (the 2026-10-21 baseline: 29% merge, 22% hold, 25% no-PR)', () => {
    // 40 reviews: 12 merge (30%), 9 hold (22.5%); 40 finished runs incl. 10 no-PR (25%).
    const d = spendDownStopLoss({ runs: sample({ merge: 12, hold: 9, fixFirst: 19, noPr: 10 }) }, undefined, AT)
    expect(d).toMatchObject({ paused: false, transition: null, reviewed: 40, finishedRuns: 40 })
  })

  it('does NOT pause a below-average but plausible app (glot.it: 23% merge)', () => {
    expect(spendDownStopLoss({ runs: sample({ merge: 9, hold: 8, fixFirst: 23, noPr: 10 }) }, undefined, AT).paused).toBe(false)
  })

  it('pauses a clearly bad app (1 of 20 mergeable), in plain words', () => {
    const d = spendDownStopLoss({ runs: sample({ merge: 1, fixFirst: 19 }) }, undefined, AT)
    expect(d).toMatchObject({
      paused: true,
      transition: 'paused',
      pausedAt: AT.toISOString(),
      reason: 'Paused: 1 of the last 20 reviewed fixes were mergeable (5%)',
    })
    expect(d.mergeUpper).toBeLessThan(0.2)
  })

  it('does not pause 2 of 20 mergeable: not reliably under 20% yet', () => {
    expect(spendDownStopLoss({ runs: sample({ merge: 2, fixFirst: 18 }) }, undefined, AT).paused).toBe(false)
  })

  it('needs 20 samples for every rule (cold start)', () => {
    expect(spendDownStopLoss({ runs: sample({ hold: 19 }) }, undefined, AT)).toMatchObject({ paused: false, mergeUpper: null })
    expect(spendDownStopLoss({ runs: sample({ noPr: 19 }) }, undefined, AT)).toMatchObject({ paused: false, noPrLower: null })
    expect(spendDownStopLoss({ runs: sample({ fixFirst: 20 }) }, undefined, AT).paused).toBe(true)
  })

  it('hold: 11 of 20 pauses (lower bound over 35%), 10 of 20 does not', () => {
    const d = spendDownStopLoss({ runs: sample({ merge: 6, hold: 11, fixFirst: 3 }) }, undefined, AT)
    expect(d.reason).toBe('Paused: The AI review said hold on 11 of the last 20 reviewed fixes (55%)')
    expect(spendDownStopLoss({ runs: sample({ merge: 6, hold: 10, fixFirst: 4 }) }, undefined, AT).paused).toBe(false)
  })

  it('no-PR: 14 of 20 finished runs pauses, 13 does not; in-flight runs are not samples', () => {
    const d = spendDownStopLoss({ runs: sample({ inFlight: 5, merge: 6, noPr: 14 }) }, undefined, AT)
    expect(d.finishedRuns).toBe(20)
    expect(d.reason).toContain('the agent opened no PR on 14 of the last 20 runs (70%)')
    expect(spendDownStopLoss({ runs: sample({ merge: 7, noPr: 13 }) }, undefined, AT).paused).toBe(false)
  })

  it('reads the newest 40, so older bad runs fall out of the window', () => {
    const runs = [...sample({ merge: 12, fixFirst: 28 }), ...sample({ fixFirst: 40, startMin: 100 })]
    expect(spendDownStopLoss({ runs }, undefined, AT)).toMatchObject({ paused: false, reviewed: 40, mergeVerdicts: 12 })
  })

  it('orders reviews by when they were reviewed, not dispatched', () => {
    // 40 bad reviews dispatched recently but reviewed long ago, and 40 good
    // ones dispatched earlier but reviewed just now: the good ones are newest.
    const bad = sample({ fixFirst: 40 }).map((r) => ({ ...r, reviewedAt: '2026-10-10T00:00:00.000Z' }))
    const good = sample({ merge: 20, fixFirst: 20, startMin: 100 }).map((r) => ({ ...r, reviewedAt: '2026-10-19T23:00:00.000Z' }))
    expect(spendDownStopLoss({ runs: [...bad, ...good] }, undefined, AT)).toMatchObject({ paused: false, mergeVerdicts: 20 })
  })
})

describe('spendDownStopLoss: while paused (hysteresis, probes, aging out)', () => {
  it('stays paused at exactly 25% merge and resumes above it', () => {
    const held = spendDownStopLoss({ runs: sample({ merge: 5, fixFirst: 15 }) }, PAUSED, AT)
    expect(held).toMatchObject({ paused: true, transition: null, pausedAt: PAUSED.pausedAt })
    expect(held.reason).toBe('Paused: 5 of the last 20 reviewed fixes were mergeable (25%), resumes above 25%')
    expect(spendDownStopLoss({ runs: sample({ merge: 6, fixFirst: 14 }) }, PAUSED, AT)).toMatchObject({
      paused: false,
      transition: 'resumed',
      resumedBy: 'rates',
    })
  })

  it('a not-paused app at 25% stays running: entry needs the bound, not the point estimate', () => {
    expect(spendDownStopLoss({ runs: sample({ merge: 5, fixFirst: 15 }) }, undefined, AT).paused).toBe(false)
  })

  it('stays paused at 30% hold or 45% no-PR', () => {
    expect(spendDownStopLoss({ runs: sample({ merge: 8, hold: 6, fixFirst: 6 }) }, PAUSED, AT).paused).toBe(true)
    expect(spendDownStopLoss({ runs: sample({ merge: 8, hold: 5, fixFirst: 7 }) }, PAUSED, AT).paused).toBe(false)
    expect(spendDownStopLoss({ runs: sample({ merge: 11, noPr: 9 }) }, PAUSED, AT).paused).toBe(true)
  })

  it('resumes when the old samples age out (under 20 left)', () => {
    expect(spendDownStopLoss({ runs: sample({ fixFirst: 5 }) }, PAUSED, AT)).toMatchObject({
      paused: false,
      transition: 'resumed',
      resumedBy: 'samples_aged_out',
    })
  })

  it('resumes when the newest 2 reviewed probes since the pause both got merge', () => {
    // Window still bad (2 merges in 40), but both probes after the pause merged.
    const probes = sample({ merge: 2, probe: true }).map((r, i) => ({
      ...r,
      at: `2026-10-20T0${i}:00:00.000Z`,
      reviewedAt: `2026-10-20T0${i}:30:00.000Z`,
    }))
    const runs = [...probes, ...sample({ fixFirst: 38, startMin: 10 })]
    // The resume restarts the window at the older resuming probe's dispatch.
    expect(spendDownStopLoss({ runs }, PAUSED, AT)).toMatchObject({
      paused: false,
      resumedBy: 'probes',
      resetAt: '2026-10-20T00:00:00.000Z',
    })
    // One merged probe is not enough; probes from before the pause do not count.
    expect(spendDownStopLoss({ runs: [probes[0], ...sample({ fixFirst: 39, startMin: 10 })] }, PAUSED, AT).paused).toBe(true)
    const early = probes.map((r) => ({ ...r, at: '2026-10-19T01:00:00.000Z' }))
    expect(spendDownStopLoss({ runs: [...early, ...sample({ fixFirst: 38, startMin: 10 })] }, PAUSED, AT).paused).toBe(true)
  })
})

describe('classifySpendDownRun', () => {
  it('sorts a run into PR, no-PR verdict, in flight or other failure', () => {
    const pr = 'https://github.com/a/b/pull/1'
    expect(classifySpendDownRun({ status: 'completed' }, { status: 'completed', pr_url: pr })).toBe('pr_opened')
    expect(classifySpendDownRun({ status: 'skipped' }, { status: 'failed', failure_category: 'needs_human' })).toBe('no_pr_verdict')
    expect(classifySpendDownRun({ status: 'completed' }, { status: 'running' })).toBe('in_flight')
    expect(classifySpendDownRun({ status: 'queued' }, null)).toBe('in_flight')
    expect(classifySpendDownRun({ status: 'completed_no_pr' }, { status: 'failed', failure_category: 'cursor_api_error' })).toBe(
      'other_failure',
    )
    expect(classifySpendDownRun({ status: 'failed' }, null)).toBe('other_failure')
  })

  it('a retry that pushed to the open PR has that PR on its job', () => {
    expect(classifySpendDownRun({ status: 'completed', pr_url: 'https://github.com/a/b/pull/7' }, { status: 'completed_no_pr', pr_url: null })).toBe('pr_opened')
    expect(classifySpendDownRun({ status: 'completed_no_pr' }, { status: 'completed_no_pr', pr_url: null })).toBe('other_failure')
  })

  it('a job skipped before an agent started is not a run; an agent verdict is', () => {
    expect(startedAnAgent({ status: 'skipped', fix_attempt_id: null })).toBe(false)
    expect(startedAnAgent({ status: 'skipped', fix_attempt_id: 'fa-1' })).toBe(true)
    expect(startedAnAgent({ status: 'queued', fix_attempt_id: null })).toBe(true)
    expect(startedAnAgent({ status: 'failed', fix_attempt_id: null })).toBe(true)
  })

  it('a draft PR attached to a running attempt is still in flight (attachPendingPr)', () => {
    expect(classifySpendDownRun({ status: 'completed' }, { status: 'running', pr_url: 'https://github.com/a/b/pull/2' })).toBe('in_flight')
  })

  it('a notes-only PR (validation_rejected) is not a PR opened', () => {
    const pr = 'https://github.com/a/b/pull/3'
    expect(
      classifySpendDownRun({ status: 'completed_no_pr', pr_url: pr }, { status: 'failed', pr_url: pr, failure_category: 'validation_rejected' }),
    ).toBe('other_failure')
  })
})

describe('effectiveStopLossResets', () => {
  it('takes the later of the console Resume and the reset carried in the summary', () => {
    const summary = {
      projects: [
        { projectId: 'a', stopLossResetAt: '2026-10-20T00:00:00Z' },
        { projectId: 'b', stopLossResetAt: '2026-10-18T00:00:00Z' },
        { projectId: 'c' },
      ],
    }
    const db = new Map([
      ['a', '2026-10-19T00:00:00Z'],
      ['b', '2026-10-19T00:00:00Z'],
    ])
    expect([...effectiveStopLossResets(db, summary).entries()]).toEqual([
      ['a', '2026-10-20T00:00:00Z'],
      ['b', '2026-10-19T00:00:00Z'],
    ])
    expect(effectiveStopLossResets(new Map(), null).size).toBe(0)
  })
})

describe('previousPauseStates', () => {
  const summary = {
    projects: [
      { projectId: 'a', paused: true, pausedAt: '2026-10-19T00:00:00Z', stopped: 'Paused: x' },
      { projectId: 'b', paused: true, pausedAt: '2026-10-19T00:00:00Z' },
      { projectId: 'c' },
    ],
  }
  it('reads the paused apps with when and why, and tolerates junk', () => {
    expect([...previousPauseStates(summary).entries()]).toEqual([
      ['a', { paused: true, pausedAt: '2026-10-19T00:00:00Z', reason: 'Paused: x' }],
      ['b', { paused: true, pausedAt: '2026-10-19T00:00:00Z', reason: null }],
    ])
    expect(previousPauseStates(null).size).toBe(0)
    expect(previousPauseStates({ projects: 'x' }).size).toBe(0)
  })
  it('drops a pause that began before the app was resumed by hand', () => {
    const resets = new Map([
      ['a', '2026-10-19T06:00:00Z'],
      ['b', '2026-10-18T00:00:00Z'],
    ])
    expect([...previousPauseStates(summary, resets).keys()]).toEqual(['b'])
  })
})

describe('spendDownScoreboard', () => {
  const run = (over: Partial<SpendDownRunRow>): SpendDownRunRow => ({
    keyId: 'k1',
    projectId: P1,
    model: 'grok',
    day: '2026-10-20',
    outcome: 'pr_opened',
    noPrVerdict: null,
    verdict: null,
    merged: false,
    latestReviewCostUsd: null,
    ...over,
  })

  it('rolls up per key × app × model × day with yields and the latest review cost per PR', () => {
    const out = spendDownScoreboard([
      run({ verdict: 'merge', merged: true, latestReviewCostUsd: 0.05 }),
      run({ verdict: 'merge', latestReviewCostUsd: 0.0512 }),
      run({ verdict: 'hold', latestReviewCostUsd: Number.NaN }),
      run({ verdict: 'fix_first', latestReviewCostUsd: 0.03 }),
      run({ outcome: 'no_pr_verdict', noPrVerdict: 'needs_human' }),
      run({ outcome: 'other_failure' }),
      run({ outcome: 'in_flight', day: '2026-10-21' }),
      run({ projectId: P2, outcome: 'no_pr_verdict', noPrVerdict: 'already_fixed' }),
      run({ projectId: P2, model: 'other', outcome: 'other_failure' }),
    ])
    expect(out.totals).toMatchObject({
      runs: 9,
      inFlight: 1,
      prsOpened: 4,
      noPrVerdicts: 2,
      otherFailures: 2,
      reviewed: 4,
      verdicts: { merge: 2, fix_first: 1, hold: 1 },
      merged: 1,
      mergeYield: 1 / 9,
      mergeableYield: 2 / 9,
      noPrByVerdict: { needs_human: 1, already_fixed: 1, not_actionable: 0, wrong_repo: 0 },
    })
    // A cost that is not a finite number is skipped, never NaN.
    expect(out.totals.latestReviewCostUsd).toBe(0.1312)
    expect(out.rows.map((r) => [r.day, r.projectId, r.model, r.runs])).toEqual([
      ['2026-10-21', P1, 'grok', 1],
      ['2026-10-20', P1, 'grok', 6],
      ['2026-10-20', P2, 'grok', 1],
      ['2026-10-20', P2, 'other', 1],
    ])
    expect(out.rows[1]).toMatchObject({ prsOpened: 4, mergeableYield: 2 / 6, mergeYield: 1 / 6 })
  })

  it('has null yields and no rows with no runs', () => {
    expect(spendDownScoreboard([])).toMatchObject({
      rows: [],
      totals: { runs: 0, mergeYield: null, mergeableYield: null, latestReviewCostUsd: 0 },
    })
  })
})

/**
 * n spend-down runs on P1 dispatched on 2026-10-19 (inside 14 days, not
 * today), each with a PR: the first `merge` reviewed merge, the next `hold`
 * hold, the rest fix_first.
 */
function yieldRows(n: number, merge: number, hold: number, meta: Record<string, unknown> = {}) {
  const jobs: Record<string, unknown>[] = []
  const attempts: Record<string, unknown>[] = []
  const reviews: Record<string, unknown>[] = []
  for (let i = 0; i < n; i++) {
    const at = new Date(Date.UTC(2026, 9, 19, 12, 59 - i)).toISOString()
    jobs.push({
      id: `sj${i}`,
      project_id: P1,
      report_id: `old${i}`,
      status: 'completed',
      fix_attempt_id: `sa${i}`,
      created_at: at,
      dispatch_metadata: { source: 'spend_down', spend_down_key_id: 'k1', model_override: 'grok', ...meta },
    })
    attempts.push({
      id: `sa${i}`,
      project_id: P1,
      report_id: `old${i}`,
      agent: 'cursor_cloud',
      status: 'completed',
      pr_url: `https://github.com/a/b/pull/${i + 1}`,
      failure_category: null,
      created_at: at,
      merged_at: i === 0 ? at : null,
      llm_model: 'grok-4.7',
    })
    reviews.push({
      id: `sr${i}`,
      fix_attempt_id: `sa${i}`,
      verdict: i < merge ? 'merge' : i < merge + hold ? 'hold' : 'fix_first',
      reviewed_at: at,
      cost_usd: '0.4000',
    })
  }
  return { fix_dispatch_jobs: jobs, fix_attempts: attempts, fix_reviews: reviews }
}

/** A dispatch stub that records calls and writes the job, as fix dispatch does. */
function recordingDispatch(db: { table: (t: string) => Record<string, unknown>[] }, at: () => Date) {
  const calls: Array<Record<string, unknown>> = []
  const fn = async (input: unknown) => {
    const i = input as { projectId: string; reportId: string; metadata: Record<string, unknown> }
    calls.push(i as never)
    db.table('fix_dispatch_jobs').push({
      id: `new${calls.length}-${at().getTime()}`,
      project_id: i.projectId,
      report_id: i.reportId,
      status: 'running',
      fix_attempt_id: null,
      created_at: at().toISOString(),
      dispatch_metadata: i.metadata,
    })
    return { ok: true } as never
  }
  return { calls, fn }
}

describe('runSpendDownForKey stop-loss', () => {
  it('pauses a clearly bad app, logs it once, and still sends it one probe a day', async () => {
    logLines.length = 0
    const db = seed(yieldRows(20, 1, 0))
    const d = recordingDispatch(db, () => NOW)
    const summary = await worker.runSpendDownForKey(db as never, key(), { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn })
    expect(d.calls).toHaveLength(1)
    expect(d.calls[0].metadata).toMatchObject({ source: 'spend_down', spend_down_probe: true })
    expect(summary.projects[0]).toMatchObject({
      projectId: P1,
      dispatched: 1,
      paused: true,
      probe: true,
      pausedAt: NOW.toISOString(),
      stopped: 'Paused: 1 of the last 20 reviewed fixes were mergeable (5%)',
      yield: { reviewed: 20, mergeRate: 0.05, holdRate: 0, finishedRuns: 20, noPrShare: 0 },
    })
    const lines = logLines.filter((l) => l.msg === 'spend-down.paused')
    expect(lines).toHaveLength(1)
    expect(lines[0].ctx).toMatchObject({ keyId: 'k1', projectId: P1, reviewed: 20, mergeRate: 0.05, finishedRuns: 20 })
    expect(lines[0].ctx.mergeUpper as number).toBeLessThan(0.2)
  })

  it('successive ticks: probe, then no second probe the same day and no repeat log, then probe-driven recovery', async () => {
    logLines.length = 0
    let now = NOW
    // 38 old runs with 1 merge: after 2 merged probes the newest 40 hold 3
    // merges (upper bound 0.17), which would pause again without the reset.
    const db = seed(yieldRows(38, 1, 0))
    const d = recordingDispatch(db, () => now)
    const k = key({ spend_down_daily_limit: 50 }) as SpendDownKey & { spend_down_last_summary?: unknown }

    const t1 = await worker.runSpendDownForKey(db as never, k, { now, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn })
    expect(t1.projects[0]).toMatchObject({ paused: true, probe: true, dispatched: 1 })

    now = new Date(NOW.getTime() + 10 * 60_000)
    const t2 = await worker.runSpendDownForKey(db as never, { ...k, spend_down_last_summary: t1 }, { now, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn })
    expect(t2.projects[0]).toMatchObject({ paused: true, dispatched: 0, pausedAt: NOW.toISOString() })
    expect(d.calls).toHaveLength(1)
    expect(logLines.filter((l) => l.msg === 'spend-down.paused')).toHaveLength(1)

    // Next day: the first probe merged, and a second probe (dispatched later) merged too.
    const probe1 = db.table('fix_dispatch_jobs').find((j) => (j.dispatch_metadata as Record<string, unknown>)?.spend_down_probe)!
    Object.assign(probe1, { fix_attempt_id: 'pa1', status: 'completed' })
    db.table('fix_dispatch_jobs').push({
      id: 'probe2',
      project_id: P1,
      report_id: 'x2',
      status: 'completed',
      fix_attempt_id: 'pa2',
      created_at: '2026-10-21T00:30:00.000Z',
      dispatch_metadata: { source: 'spend_down', spend_down_key_id: 'k1', spend_down_probe: true },
    })
    for (const [id, reviewed] of [['pa1', '2026-10-20T12:00:00.000Z'], ['pa2', '2026-10-21T01:00:00.000Z']]) {
      db.table('fix_attempts').push({ id, project_id: P1, report_id: id, agent: 'cursor_cloud', status: 'completed', pr_url: `https://github.com/a/b/pull/${id}` })
      db.table('fix_reviews').push({ fix_attempt_id: id, verdict: 'merge', reviewed_at: reviewed, cost_usd: '0.4' })
    }
    now = new Date('2026-10-21T09:00:00Z')
    const t3 = await worker.runSpendDownForKey(db as never, { ...k, spend_down_last_summary: t2 }, { now, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn })
    expect(t3.projects[0].paused).toBeUndefined()
    expect(t3.projects[0].dispatched).toBeGreaterThan(1)
    expect(logLines.find((l) => l.msg === 'spend-down.resumed')?.ctx).toMatchObject({ projectId: P1, resumedBy: 'probes' })
    // The resume acts as a reset at the first resuming probe's dispatch:
    // stored on the app (service role) and carried in the summary.
    const settings = db.table('project_settings').find((r) => r.project_id === P1)!
    expect(settings.spend_down_stop_loss_reset_at).toBe(NOW.toISOString())
    expect(t3.projects[0].stopLossResetAt).toBe(NOW.toISOString())

    // The tick AFTER the resume: the old window no longer counts, so the app
    // stays running in cold start instead of pausing again. Drop the column
    // value to prove the summary alone holds it (before the migration).
    delete settings.spend_down_stop_loss_reset_at
    logLines.length = 0
    now = new Date('2026-10-21T09:10:00Z')
    const t4 = await worker.runSpendDownForKey(db as never, { ...k, spend_down_last_summary: t3 }, { now, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn })
    expect(t4.projects[0].paused).toBeUndefined()
    expect(t4.projects[0]).toMatchObject({ stopLossResetAt: NOW.toISOString(), yield: { reviewed: 2, mergeRate: 1, mergeUpper: null } })
    // Running, not paused: it only stops because every open report was tried this week.
    expect(t4.projects[0].stopped).toBe('No open report to fix')
    expect(logLines.some((l) => l.msg === 'spend-down.paused')).toBe(false)
  })

  it('keeps pauses and resets while the key is out of its window', async () => {
    const prev = {
      projects: [
        { projectId: P1, dispatched: 0, paused: true, pausedAt: '2026-10-19T13:00:00.000Z', stopped: 'Paused: x', yield: { reviewed: 20 } },
        { projectId: P2, dispatched: 2, stopLossResetAt: '2026-10-19T00:00:00.000Z' },
        { projectId: P3, dispatched: 1 },
      ],
    }
    const dispatch = vi.fn(async () => ({ ok: true }))
    const s = await worker.runSpendDownForKey(
      seed() as never,
      { ...key({ credits_expire_at: '2026-10-20T08:00:00Z' }), spend_down_last_summary: prev },
      { now: NOW, dispatch },
    )
    expect(s.state).toBe('expired')
    expect(dispatch).not.toHaveBeenCalled()
    expect(s.projects).toEqual([
      { projectId: P1, dispatched: 0, paused: true, pausedAt: '2026-10-19T13:00:00.000Z', stopped: 'Paused: x', carried: true },
      { projectId: P2, dispatched: 0, stopLossResetAt: '2026-10-19T00:00:00.000Z', carried: true },
    ])
  })

  it('a Resume (stop_loss_reset_at) ignores the earlier samples and the earlier pause', async () => {
    logLines.length = 0
    const db = seed(yieldRows(20, 1, 0))
    const settings = db.table('project_settings').find((s) => s.project_id === P1)!
    settings.spend_down_stop_loss_reset_at = '2026-10-20T08:00:00.000Z'
    const d = recordingDispatch(db, () => NOW)
    const summary = await worker.runSpendDownForKey(
      db as never,
      { ...key(), spend_down_last_summary: { projects: [{ projectId: P1, paused: true, pausedAt: '2026-10-19T13:00:00.000Z' }] } },
      { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: d.fn },
    )
    expect(summary.projects[0]).toMatchObject({ dispatched: 3, yield: { reviewed: 0, finishedRuns: 0 } })
    expect(summary.projects[0].paused).toBeUndefined()
    expect(d.calls.every((c) => !(c.metadata as Record<string, unknown>).spend_down_probe)).toBe(true)
  })

  it('carries a pause forward for an app the tick did not reach', async () => {
    const db = seed({
      fix_dispatch_jobs: [
        { id: 'd1', project_id: P1, report_id: 'x', status: 'running', created_at: '2026-10-20T01:00:00Z', dispatch_metadata: { spend_down_key_id: 'k1' } },
      ],
    })
    const prev = { projects: [{ projectId: P1, paused: true, pausedAt: '2026-10-19T13:00:00.000Z', stopped: 'Paused: x' }] }
    const summary = await worker.runSpendDownForKey(
      db as never,
      { ...key({ spend_down_daily_limit: 1 }), spend_down_last_summary: prev },
      { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: async () => ({ ok: true }) },
    )
    expect(summary.projects).toEqual([
      { projectId: P1, dispatched: 0, paused: true, pausedAt: '2026-10-19T13:00:00.000Z', stopped: 'Paused: x', carried: true },
    ])
  })

  it('samples only spend-down runs: manual dispatches on the same app are not evidence', async () => {
    const rows = yieldRows(20, 0, 0)
    rows.fix_dispatch_jobs = rows.fix_dispatch_jobs.map((j) => ({ ...j, dispatch_metadata: { source: 'manual' } }))
    const summary = await worker.runSpendDownForKey(seed(rows) as never, key(), { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: async () => ({ ok: true }) })
    expect(summary.projects[0]).toMatchObject({ dispatched: 3, yield: { reviewed: 0 } })
  })

  it("counts another key's spend-down runs on the same app", async () => {
    const summary = await worker.runSpendDownForKey(seed(yieldRows(20, 0, 0, { spend_down_key_id: 'old-key' })) as never, key(), {
      now: NOW,
      checkBudget: allowAll, openPrBrake: noPrBrake,
      dispatch: async () => ({ ok: true }),
    })
    expect(summary.projects[0]).toMatchObject({ paused: true, yield: { reviewed: 20 } })
  })

  it('ignores runs older than 14 days', async () => {
    const rows = yieldRows(20, 0, 0)
    rows.fix_dispatch_jobs = rows.fix_dispatch_jobs.map((j) => ({ ...j, created_at: '2026-10-05T00:00:00.000Z' }))
    const summary = await worker.runSpendDownForKey(seed(rows) as never, key(), { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: async () => ({ ok: true }) })
    expect(summary.projects[0]).toMatchObject({ yield: { reviewed: 0 } })
    expect(summary.projects[0].paused).toBeUndefined()
  })

  it('stays quiet in cold start: 19 held reviews do not pause or log', async () => {
    logLines.length = 0
    const summary = await worker.runSpendDownForKey(seed(yieldRows(19, 0, 19)) as never, key(), {
      now: NOW,
      checkBudget: allowAll, openPrBrake: noPrBrake,
      dispatch: async () => ({ ok: true }),
    })
    expect(summary.projects[0].paused).toBeUndefined()
    expect(logLines.some((l) => l.msg === 'spend-down.paused' || l.msg === 'spend-down.resumed')).toBe(false)
  })

  it('stores the pause on the key summary, so the next tick knows', async () => {
    const db = seed(yieldRows(20, 0, 10))
    await worker.runSpendDown(db as never, { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: async () => ({ ok: true }) })
    const stored = db.table('byok_keys').find((k: Record<string, unknown>) => k.id === 'k1') as Record<string, unknown>
    expect([...previousPauseStates(stored.spend_down_last_summary).keys()]).toEqual([P1])
  })
})

describe('runSpendDown tick lease', () => {
  const run = (db: ReturnType<typeof seed>) =>
    worker.runSpendDown(db as never, { now: NOW, checkBudget: allowAll, openPrBrake: noPrBrake, dispatch: async () => ({ ok: true }) })
  const k1 = (db: ReturnType<typeof seed>) => db.table('byok_keys').find((k) => k.id === 'k1') as Record<string, unknown>

  it('skips a key another tick holds, and frees the lease after its own tick', async () => {
    logLines.length = 0
    const db = seed()
    k1(db).spend_down_claimed_until = new Date(NOW.getTime() + 60_000).toISOString()
    expect(await run(db)).toEqual([])
    expect(k1(db).spend_down_last_run_at).toBeUndefined()
    expect(logLines.some((l) => l.msg === 'spend-down.key_busy')).toBe(true)

    k1(db).spend_down_claimed_until = new Date(NOW.getTime() - 60_000).toISOString()
    const out = await run(db)
    expect(out).toHaveLength(1)
    expect(k1(db).spend_down_claimed_until).toBeNull()
    expect(k1(db).spend_down_last_run_at).toBe(NOW.toISOString())
  })
})

describe('cachedYieldSamples', () => {
  it('reads an app once per tick', async () => {
    const db = seed(yieldRows(3, 1, 0))
    const from = vi.spyOn(db, 'from')
    const cache: SpendDownYieldCache = new Map()
    const a = await cachedYieldSamples(cache, db as never, P1, NOW, null)
    const b = await cachedYieldSamples(cache, db as never, P1, NOW, null)
    expect(b).toBe(a)
    expect(from.mock.calls.filter(([t]) => t === 'fix_dispatch_jobs')).toHaveLength(1)
  })
})

describe('spendDownStopLoss: a fix that regressed after a Mushi merge counts as a hold (ADR 0035)', () => {
  it('turns one regressed "merge" into the hold that pauses the app', () => {
    const runs = sample({ merge: 6, hold: 10, fixFirst: 4 })
    expect(spendDownStopLoss({ runs }, undefined, AT).paused).toBe(false)
    const regressed = runs.map((r, i) => (i === 0 ? { ...r, regressedAt: '2026-10-19T06:00:00.000Z' } : r))
    const d = spendDownStopLoss({ runs: regressed }, undefined, AT)
    expect(d).toMatchObject({ paused: true, holdVerdicts: 11, mergeVerdicts: 5 })
    expect(d.reason).toMatch(/hold on 11 of the last 20/)
  })

  it('counts a regressed run with no review as a reviewed hold', () => {
    const runs = sample({ merge: 6, hold: 10, fixFirst: 3, other: 1 })
    const last = runs.length - 1
    const regressed = runs.map((r, i) => (i === last ? { ...r, regressedAt: '2026-10-19T06:00:00.000Z' } : r))
    expect(spendDownStopLoss({ runs: regressed }, undefined, AT)).toMatchObject({ reviewed: 20, holdVerdicts: 11, paused: true })
  })

  it('a regressed probe does not count toward probe recovery', () => {
    const probes = sample({ merge: 2, probe: true }).map((r) => ({ ...r, at: '2026-10-20T08:00:00.000Z', reviewedAt: '2026-10-20T08:00:00.000Z' }))
    expect(spendDownStopLoss({ runs: [...probes, ...sample({ merge: 3, fixFirst: 17, startMin: 10 })] }, PAUSED, AT)).toMatchObject({ resumedBy: 'probes' })
    const regressedProbe = probes.map((r, i) => (i === 0 ? { ...r, regressedAt: '2026-10-20T08:30:00.000Z' } : r))
    expect(spendDownStopLoss({ runs: [...regressedProbe, ...sample({ merge: 3, fixFirst: 17, startMin: 10 })] }, PAUSED, AT)).toMatchObject({ paused: true, resumedBy: null })
  })
})

describe('isCursorKeyLimitError', () => {
  it('matches Cursor refusing a dispatch for the account usage limit, nothing else', () => {
    expect(isCursorKeyLimitError('Cursor API 400 usage_limit_exceeded: On-demand usage is required.')).toBe(true)
    expect(isCursorKeyLimitError("Cursor API 400 validation_error: Failed to verify existence of branch 'main'")).toBe(false)
    expect(isCursorKeyLimitError(null)).toBe(false)
    expect(isCursorKeyLimitError("Cursor run ERROR: You've hit your usage limit for this plan.")).toBe(true)
    expect(isCursorKeyLimitError('Usage limit reached. Upgrade to continue.')).toBe(true)
    expect(isCursorKeyLimitError('Cursor API 429 rate_limited: Too many requests')).toBe(false)
  })

  it('still knows a spent plan when Cursor renames the code or rewords the message', () => {
    expect(isCursorKeyLimitError('Cursor API 402 payment_required: Add a payment method to continue.')).toBe(true)
    expect(isCursorKeyLimitError('Cursor API 400 quota_exceeded: Monthly quota reached')).toBe(true)
    expect(isCursorKeyLimitError('Cursor API 403 usage_exhausted: Included usage is used up')).toBe(true)
    expect(isCursorKeyLimitError('Cursor API 400 plan_limit_reached: Upgrade your plan')).toBe(true)
    expect(isCursorKeyLimitError('Cursor API 400 insufficient_credits: Not enough credits')).toBe(true)
    // A rate limit, a 4020-ish id, a branch named "quota" and a plain 500 are not a spent plan.
    expect(isCursorKeyLimitError('Cursor API 429 too_many_requests: Slow down')).toBe(false)
    expect(isCursorKeyLimitError('Cursor API 500 internal_error: request 40213 failed')).toBe(false)
    expect(isCursorKeyLimitError("Cursor API 400 validation_error: branch 'fix/quota' not found")).toBe(false)
  })
})

describe('reportsToRetryAfterKeyLimit', () => {
  const now = new Date('2026-10-23T13:00:00Z')
  const limit = 'Cursor API 400 usage_limit_exceeded: On-demand usage is required. Enable on-demand usage at https://www.cursor.com/dashboard?tab=settings to continue using Background Agents.'
  const unusable = 'Spend-down Cursor key is not usable for this app.'
  it('lets a report the pinned key could not run go again on the next tick, at most twice', () => {
    expect(isSpendDownPinnedKeyUnavailable(unusable)).toBe(true)
    expect(isSpendDownPinnedKeyUnavailable(limit)).toBe(false)
    const out = reportsToRetryAfterKeyLimit(
      [
        // Five minutes ago: the next spend-down tick, not a 30-minute wait.
        { report_id: 'a', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T12:55:00Z' },
        { report_id: 'b', failure_category: 'cursor_api_error', error: unusable, created_at: '2026-10-23T12:50:00Z' },
        { report_id: 'c', failure_category: 'cursor_api_error', error: 'Cursor API 500 internal', created_at: '2026-10-23T12:55:00Z' },
        { report_id: 'd', failure_category: 'needs_human', error: 'Agent says this needs a person', created_at: '2026-10-23T10:00:00Z' },
        { report_id: 'e', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T10:00:00Z' },
        { report_id: 'e', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T11:00:00Z' },
        { report_id: 'e', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T12:00:00Z' },
        { report_id: 'f', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T09:00:00Z' },
        { report_id: 'f', failure_category: null, error: null, created_at: '2026-10-23T12:00:00Z' },
        { report_id: 'g', failure_category: 'unknown', error: unusable, created_at: '2026-10-23T12:50:00Z' },
        { report_id: 'h', failure_category: 'cursor_api_error', error: limit, created_at: '2026-10-23T13:05:00Z' },
      ],
      now,
    )
    // a: usage limit 5 min ago. b: pin already unusable 10 min ago.
    // c: another API error. d: the agent's answer. e: refused three times already.
    // f: a later attempt ran. g: the unusable message under another category. h: timestamp is in the future.
    expect([...out].sort()).toEqual(['a', 'b'])
  })
})

describe('reportsToRetryAfterHold', () => {
  it('retries a report whose newest PR was held 12 h ago, under three attempts', () => {
    const now = new Date('2026-10-24T12:00:00Z')
    const attempts = [
      { id: 'a1', report_id: 'a', created_at: '2026-10-23T20:00:00Z' },
      { id: 'b1', report_id: 'b', created_at: '2026-10-24T06:00:00Z' },
      { id: 'c1', report_id: 'c', created_at: '2026-10-22T00:00:00Z' },
      { id: 'c2', report_id: 'c', created_at: '2026-10-23T00:00:00Z' },
      { id: 'd1', report_id: 'd', created_at: '2026-10-20T00:00:00Z' },
      { id: 'd2', report_id: 'd', created_at: '2026-10-21T00:00:00Z' },
      { id: 'd3', report_id: 'd', created_at: '2026-10-22T00:00:00Z' },
      { id: 'e1', report_id: 'e', created_at: '2026-10-20T00:00:00Z' },
      { id: 'e2', report_id: 'e', created_at: '2026-10-21T00:00:00Z' },
    ]
    const held = new Set(['a1', 'b1', 'c2', 'd3', 'e1'])
    // a: held 16 h ago. b: held only 6 h ago. c: second attempt held. d: three attempts already.
    // e: the held attempt is not the newest one (a later attempt is merge-approved or still open).
    expect([...reportsToRetryAfterHold(attempts, held, now)].sort()).toEqual(['a', 'c'])
  })

  it('counts attempts only since the report was last reopened (report f22ee9ef, 2026-12-15)', () => {
    const now = new Date('2026-12-15T18:00:00Z')
    // Two PRs before the reopen on 12-10, then one held PR that Decide for me closed.
    const attempts = [
      { id: 'f1', report_id: 'f', created_at: '2026-12-03T23:59:27Z' },
      { id: 'f2', report_id: 'f', created_at: '2026-12-05T01:31:35Z' },
      { id: 'f3', report_id: 'f', created_at: '2026-12-15T04:28:11Z' },
      { id: 'g1', report_id: 'g', created_at: '2026-12-11T00:00:00Z' },
      { id: 'g2', report_id: 'g', created_at: '2026-12-12T00:00:00Z' },
      { id: 'g3', report_id: 'g', created_at: '2026-12-13T00:00:00Z' },
    ]
    const held = new Set(['f3', 'g3'])
    const reopened = new Map([['f', '2026-12-10T05:40:04Z'], ['g', '2026-12-10T05:40:04Z']])
    // Without the window f has three attempts and is never retried.
    expect([...reportsToRetryAfterHold(attempts, held, now)]).toEqual([])
    // With it, f has one attempt since the reopen; g still has three.
    expect([...reportsToRetryAfterHold(attempts, held, now, reopened)]).toEqual(['f'])
  })
})

describe('spendDownOutrankNote', () => {
  const project = {
    id: P1, organization_id: ORG, autofix_enabled: true, has_repo: true, has_legacy_key: false,
  }
  const orgKey = (id: string, priority: number, label: string): CursorPoolKey & { label: string } => ({
    id, label, project_id: null, organization_id: ORG, priority, status: 'active', test_status: 'ok',
  })

  it('names the org key that pays first', () => {
    const keys = [orgKey('ayako', 10, 'ayako'), orgKey('spare', 50, 'spare-key')]
    expect(spendDownOutrankNote('spare', [project], keys)).toBe(
      'ayako pays for these apps first (priority 10); this key takes over when ayako runs out or is removed',
    )
    expect(spendDownOutrankNote('ayako', [project], keys)).toBeNull()
  })

  it('names a universal key of the same owner, and not another owner\'s', () => {
    const project = {
      id: P1, organization_id: ORG, autofix_enabled: true, has_repo: true, has_legacy_key: false,
      org_owner_ids: ['kenji', 'other'],
    }
    const universal = (id: string, priority: number, owner: string | null, label: string) => ({
      id, label, project_id: null, organization_id: null, owner_user_id: owner, priority, status: 'active', test_status: 'ok',
    })
    const same = [universal('ayako', 10, 'kenji', 'ayako'), universal('spare', 50, 'kenji', 'spare-key')]
    expect(spendDownOutrankNote('spare', [project], same)).toBe(
      'ayako pays for these apps first (priority 10); this key takes over when ayako runs out or is removed',
    )
    const otherOwner = [universal('ayako', 10, 'other', 'ayako'), universal('spare', 50, 'kenji', 'spare-key')]
    expect(spendDownOutrankNote('spare', [project], otherOwner)).toBeNull()
    // The winner is selectable, but this key has no owner id: do not borrow the winner's label.
    const noOwnerOnMine = [universal('ayako', 10, 'kenji', 'ayako'), universal('spare', 50, null, 'spare-key')]
    expect(spendDownOutrankNote('spare', [project], noOwnerOnMine)).toBeNull()
  })

  it('stays quiet when an app key, a missing repo, or auto-fix off explains the idle key', () => {
    const keys = [
      orgKey('ayako', 10, 'ayako'),
      orgKey('spare', 50, 'spare-key'),
      { id: 'own', label: 'hirose', project_id: P1, organization_id: null, priority: 10, status: 'active', test_status: 'ok' },
    ]
    expect(spendDownOutrankNote('spare', [project], keys)).toBeNull()
    expect(spendDownOutrankNote('spare', [{ ...project, has_repo: false }], keys.slice(0, 2))).toBeNull()
    expect(spendDownOutrankNote('spare', [{ ...project, autofix_enabled: false }], keys.slice(0, 2))).toBeNull()
  })
})

describe('a used-up Cursor key hands its apps to the next one (2026-10-24)', () => {
  it('skips a key whose exhausted_until is in the future, and takes it back after', () => {
    const project = { id: 'p1', organization_id: 'o1', has_legacy_key: false, org_owner_ids: [] }
    const keys = [
      { id: 'ayako', project_id: null, organization_id: 'o1', priority: 10, status: 'active', test_status: 'ok', exhausted_until: '2026-10-24T12:00:00Z' },
      { id: 'spare', project_id: null, organization_id: 'o1', priority: 50, status: 'active', test_status: 'ok', exhausted_until: null },
    ]
    expect(firstCursorKeyFor(project, keys, Date.parse('2026-10-24T08:00:00Z'))).toBe('spare')
    expect(firstCursorKeyFor(project, keys, Date.parse('2026-10-24T13:00:00Z'))).toBe('ayako')
  })
})

describe('an app whose own keys are used up goes to its organization, then universal keys, not its legacy key', () => {
  it('skips the legacy Integrations key when the app has pool keys of its own', () => {
    const now = Date.parse('2026-10-24T08:00:00Z')
    const used = { status: 'active', test_status: 'ok', exhausted_until: '2026-10-29T00:00:00Z' }
    const glot = { id: 'glot', organization_id: 'kenji', has_legacy_key: true, org_owner_ids: ['owner'] }
    const keys = [
      { id: 'hirose', project_id: 'glot', organization_id: null, priority: 100, ...used },
      { id: 'ayako', project_id: null, organization_id: 'kenji', priority: 10, status: 'active', test_status: 'ok' },
      { id: 'spare', project_id: null, organization_id: null, owner_user_id: 'owner', priority: 50, status: 'active', test_status: 'ok' },
    ]
    expect(firstCursorKeyFor(glot, keys, now)).toBe('ayako')
    const mushi = { id: 'mushi', organization_id: 'mm', has_legacy_key: true, org_owner_ids: ['owner'] }
    expect(firstCursorKeyFor(mushi, [{ id: 'hirose-shared', project_id: 'mushi', organization_id: null, priority: 100, ...used }, keys[2]], now)).toBe('spare')
    // No pool key of its own: the legacy key still comes first (ADR 0023).
    expect(firstCursorKeyFor({ ...mushi, id: 'other' }, [keys[2]], now)).toBe('legacy')
  })
})

