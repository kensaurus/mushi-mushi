/**
 * FILE: packages/server/src/__tests__/report-signal.test.ts
 * PURPOSE: People's reports and machine guesses are separate (ADR 0075 §7).
 *          Guards the one definition of a guess, its mirror in the migration's
 *          generated `lane` column, the Fix block, and that Stage 2 (the
 *          diagnosis the plan counts) is skipped for an unpromoted guess.
 *
 * Regression: on glot.it (30 days to 2026-11-30) 393 code-audit findings and
 * Sentry's "Rage click: 3x on …" guesses sat in Bugs beside 1 person's
 * report, each with a Fix button, and the rage clicks spent diagnoses.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FIX_TAKEN_STATUSES,
  SIGNAL_SOURCES,
  SIGNAL_TTL_DAYS,
  deferDiagnosisForSignal,
  isMachineGuess,
  isReportKind,
  laneForKind,
  reportLane,
  signalDispatchBlock,
  signalExpiresAt,
} from '../../supabase/functions/_shared/report-signal.ts'
import { bugStateReportInput, deriveBugState, offersFix } from '../../supabase/functions/_shared/bug-state.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261130200000_report_signals.sql'), 'utf8')

describe('what is a machine guess', () => {
  it('a code-audit finding is a guess', () => {
    expect(isMachineGuess({ source: 'code_audit', description: 'Study hub loading has no name a screen reader can speak' })).toBe(true)
  })

  it("a Sentry rage or dead click is a guess, matched on Sentry's title", () => {
    expect(isMachineGuess({ source: 'sentry', description: 'Rage click: 3x on a[Browse Lessons].inline-flex at /practice' })).toBe(true)
    expect(isMachineGuess({ source: 'sentry', description: 'Dead click on button[Play] (captured by Sentry)' })).toBe(true)
    expect(isMachineGuess({ source: 'sentry', description: 'rage tap: 4x on span[1]' })).toBe(true)
  })

  it('a thrown error, measured slowness with no signal kind, and a person stay bugs', () => {
    expect(isMachineGuess({ source: 'sentry', description: "TypeError: Cannot read properties of undefined (reading 'waiting')" })).toBe(false)
    expect(isMachineGuess({ source: 'sentry', description: 'Poor INP: 624.0 on /literacy/u1' })).toBe(false)
    expect(isMachineGuess({ source: 'sentry', description: 'Ragged clicks are not a title' })).toBe(false)
    // A person typing the words is still a person.
    expect(isMachineGuess({ source: 'widget', description: 'Rage click: the Play button does nothing' })).toBe(false)
    expect(isMachineGuess({ source: null, description: 'Rage click: x' })).toBe(false)
  })

  it('a vulnerability or a broken live page never expires out of sight', () => {
    for (const source of ['security_advisory', 'security_scan', 'site_watch', 'site_audit', 'cloudwatch', 'sdk_health']) {
      expect(isMachineGuess({ source, description: 'x' }), source).toBe(false)
    }
  })
})

describe('lane', () => {
  it('a guess is a signal until a person promotes it', () => {
    expect(reportLane({ source: 'code_audit', status: 'classified' })).toBe('signal')
    expect(reportLane({ source: 'code_audit', status: 'classified', signal_promoted_at: '2026-11-30T00:00:00Z' })).toBe('bug')
  })

  it('a guess a fix was taken on stays a bug, so its PR is not hidden', () => {
    for (const status of FIX_TAKEN_STATUSES) expect(reportLane({ source: 'code_audit', status }), status).toBe('bug')
    expect(reportLane({ source: 'code_audit', status: 'dismissed' })).toBe('signal')
  })

  it('the stored column wins', () => {
    expect(reportLane({ lane: 'bug', source: 'code_audit', status: 'new' })).toBe('bug')
    expect(reportLane({ lane: 'signal', source: 'widget' })).toBe('signal')
  })

  it("the migration's generated column says the same thing", () => {
    const lane = MIGRATION.slice(MIGRATION.indexOf('add column if not exists lane'), MIGRATION.indexOf('end\n  ) stored'))
    for (const s of SIGNAL_SOURCES) expect(lane).toContain(`source = '${s}'`)
    expect(lane).toContain(`status in (${FIX_TAKEN_STATUSES.map((s) => `'${s}'`).join(', ')})`)
    expect(lane).toContain("source = 'sentry' and description ~* '^(rage|dead) (click|tap)([^a-z]|$)'")
    expect(lane).toContain("when signal_promoted_at is not null then 'bug'")
  })

  it('a Sentry issue intake filed with a signal kind is a signal until promoted (ADR 0076)', () => {
    // The title alone does not make a web vital a guess: a project can turn
    // that off, and rows filed before 2026-12-01 carry no kind.
    expect(isMachineGuess({ source: 'sentry', description: 'Poor INP: 624.0 on /literacy/u1', signal_kind: 'web_vital' })).toBe(true)
    expect(reportLane({ source: 'sentry', description: 'Failed to download from x', signal_kind: 'title_pattern', status: 'classified' })).toBe('signal')
    expect(reportLane({ source: 'sentry', signal_kind: 'below_threshold', status: 'new', signal_promoted_at: '2026-12-01T00:00:00Z' })).toBe('bug')
    expect(reportLane({ source: 'sentry', signal_kind: 'web_vital', status: 'fixing' })).toBe('bug')
  })

  it("the 2026-12-01 migration's lane expression adds signal_kind and keeps every earlier rule", () => {
    const next = readFileSync(resolve(__dirname, '../../supabase/migrations/20261201160000_sentry_tenant_guard_verdicts_noise.sql'), 'utf8')
    const lane = next.slice(next.indexOf('alter column lane set expression'), next.indexOf('end\n  );'))
    expect(lane).toContain("when signal_kind is not null then 'signal'")
    for (const s of SIGNAL_SOURCES) expect(lane).toContain(`source = '${s}'`)
    expect(lane).toContain(`status in (${FIX_TAKEN_STATUSES.map((s) => `'${s}'`).join(', ')})`)
    expect(lane).toContain("source = 'sentry' and description ~* '^(rage|dead) (click|tap)([^a-z]|$)'")
    // Promotion and a taken fix still win over the kind.
    expect(lane.indexOf("when signal_promoted_at is not null then 'bug'")).toBeLessThan(lane.indexOf('when signal_kind is not null'))
    expect(lane.indexOf('status in (')).toBeLessThan(lane.indexOf('when signal_kind is not null'))
    // The kinds the CHECK allows are the kinds ingest writes.
    for (const kind of ['behaviour', 'web_vital', 'title_pattern', 'below_threshold']) expect(next).toContain(`'${kind}'`)
  })

  it('the expiry job only stamps, never deletes, and keeps the 14 days', () => {
    expect(MIGRATION).toContain('set signal_expired_at = now()')
    expect(MIGRATION).not.toMatch(/delete\s+from\s+public\.reports/i)
    expect(MIGRATION).toContain(`greatest(p_days, ${SIGNAL_TTL_DAYS})`)
  })

  it('kind maps to lane, bugs by default', () => {
    expect(laneForKind('bugs')).toBe('bug')
    expect(laneForKind('signals')).toBe('signal')
    expect(isReportKind('signals')).toBe(true)
    expect(isReportKind('guesses')).toBe(false)
  })

  it('a signal expires 14 days after it arrived', () => {
    expect(signalExpiresAt('2026-11-20T10:00:00.000Z')).toBe('2026-12-04T10:00:00.000Z')
    expect(signalExpiresAt('nope')).toBeNull()
  })
})

describe('no Fix button and no diagnosis for a guess', () => {
  it('blocks a fix until it is promoted', () => {
    expect(signalDispatchBlock({ lane: 'signal' })).toMatch(/Promote it to a bug first/)
    expect(signalDispatchBlock({ lane: 'bug', source: 'code_audit' })).toBeNull()
  })

  it('offers no fix even for a confident guess', () => {
    expect(offersFix({ source: 'code_audit', confidence: 0.95 })).toBe(true)
    expect(offersFix({ source: 'code_audit', confidence: 0.95, signal: true })).toBe(false)
  })

  it('the bug state leads with Promote, never Fix', () => {
    const report = bugStateReportInput({ status: 'classified', source: 'code_audit', confidence: 0.95, lane: 'signal', stage1_category: 'bug' })
    expect(report.signal).toBe(true)
    const state = deriveBugState({ report, truth: null })
    expect(state).toMatchObject({ state: 'new', fix_offered: false, action: { kind: 'promote', label: 'Promote to bug' } })
    expect(state.line).toMatch(/No person reported this/)
  })

  it('a promoted guess is a bug again, with the normal rules', () => {
    const report = bugStateReportInput({ status: 'classified', source: 'code_audit', confidence: 0.95, lane: 'bug', stage2_category: 'bug' })
    expect(report.signal).toBe(false)
    expect(deriveBugState({ report, truth: null }).fix_offered).toBe(true)
  })

  it('a dismissed signal reads Closed, not Promote', () => {
    const report = bugStateReportInput({ status: 'dismissed', source: 'code_audit', lane: 'signal' })
    expect(deriveBugState({ report, truth: null }).state).toBe('closed')
  })

  it('defers Stage 2 for an unpromoted guess only', () => {
    expect(deferDiagnosisForSignal({ lane: 'signal' })).toBe(true)
    expect(deferDiagnosisForSignal({ source: 'sentry', description: 'Rage click: 3x on x', status: 'new' })).toBe(true)
    expect(deferDiagnosisForSignal({ source: 'sentry', description: 'Rage click: 3x on x', status: 'new', signal_promoted_at: '2026-11-30T00:00:00Z' })).toBe(false)
    expect(deferDiagnosisForSignal({ source: 'sentry', description: 'TypeError: x', status: 'new' })).toBe(false)
  })

  it('classify-report returns before the quota gate and the usage row for a guess', () => {
    const src = readFileSync(resolve(FUNCTIONS, 'classify-report/index.ts'), 'utf8')
    const guard = src.indexOf('if (deferDiagnosisForSignal(')
    expect(guard).toBeGreaterThan(0)
    expect(guard).toBeLessThan(src.indexOf('await checkDiagnosisQuota(db, projectId)'))
    expect(guard).toBeLessThan(src.indexOf("event_name: 'diagnoses'"))
    // No processing_error on the way out: that would read as a failed diagnosis.
    const branch = src.slice(guard, src.indexOf('// ── Dedup short-circuit'))
    expect(branch).not.toContain('processing_error')
  })

  it('fast-filter stops a guess at Stage 1 and sends a promoted one to Stage 2', () => {
    const src = readFileSync(resolve(FUNCTIONS, 'fast-filter/index.ts'), 'utf8')
    expect(src).toContain('let forceStage2 = promoted')
    expect(src).toContain('if (signalDeferred || (classification.confidence > confidenceThreshold && !forceStage2) || usedHeuristic)')
  })

  it('a promoted guess is never closed as a bot duplicate on its re-run', () => {
    expect(readFileSync(resolve(FUNCTIONS, '_shared/duplicate-merge.ts'), 'utf8')).toContain('if (incoming?.signal_promoted_at) return null')
  })

  it("the Bugs page's status chips count bugs only, with the old count before the migration", () => {
    const src = readFileSync(resolve(FUNCTIONS, 'api/routes/dashboard.ts'), 'utf8')
    expect(src).toContain("db.rpc('count_by_column_in_lane', { col, project_ids: projectIds, p_lane: 'bug' })")
    expect(MIGRATION).toContain('revoke all on function public.count_by_column_in_lane(text, uuid[], text) from anon, authenticated')
  })

  it('every dispatch path refuses an unpromoted guess', () => {
    expect(readFileSync(resolve(FUNCTIONS, 'api/routes/fix-dispatch.ts'), 'utf8')).toContain("code: 'SIGNAL_NOT_PROMOTED'")
    expect(readFileSync(resolve(FUNCTIONS, '_shared/dispatch.ts'), 'utf8')).toContain("code: 'SIGNAL_NOT_PROMOTED'")
    expect(readFileSync(resolve(FUNCTIONS, 'fix-worker/index.ts'), 'utf8')).toContain('signalDispatchBlock(report')
  })
})
