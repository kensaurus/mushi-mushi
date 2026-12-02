/**
 * FILE: prompt-governance.test.ts
 * PURPOSE: ADR 0089 prompt rules, on the pure module and through prompt-ab:
 *          - only an approved, live candidate is served; the first candidate
 *            in row order no longer wins at 0%;
 *          - a project that uses the global prompt also gets the global A/B
 *            arm (it never did: a global stage2 arm at 50% served nobody);
 *          - the nightly lift rule files a proposal and never promotes;
 *          - the judge never scores or proposes its own stage;
 *          - scores are keyed to the immutable row id;
 *          - weekly drift per (stage, version, model) is worded plainly.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))

import {
  planPromptSelection,
  promotionProposalVerdict,
  promptDriftAlerts,
  rolloutChange,
  type PromptRowLike,
} from '../../supabase/functions/_shared/prompt-governance.ts'
import { fileProposalIfReady, getPromptForStage, recordPromptResult } from '../../supabase/functions/_shared/prompt-ab.ts'

const P = 'p1'
const APPROVED = '2026-12-01T00:00:00Z'

function row(over: Partial<PromptRowLike & Row> = {}): PromptRowLike & Row {
  return {
    id: 'r', project_id: P, stage: 'stage2', version: 'v', prompt_template: 'T', content_hash: 'h',
    is_active: false, is_candidate: false, traffic_percentage: 0, rollout_paused: false, rollout_canary_pct: 0,
    rollout_approved_at: null, archived_at: null, created_at: '2026-11-01T00:00:00Z', judge_rubric: null,
    avg_judge_score: null, total_evaluations: 0,
    ...over,
  } as PromptRowLike & Row
}

afterEach(() => vi.restoreAllMocks())

describe('planPromptSelection', () => {
  const globalActive = row({ id: 'g-active', project_id: null, version: 'v1', is_active: true })

  it('ignores a candidate nobody approved, whatever its share', () => {
    const plan = planPromptSelection([row({ id: 'c', is_candidate: true, traffic_percentage: 100 })], [globalActive], 'stage2')
    expect(plan.baseline?.id).toBe('g-active')
    expect(plan.candidate).toBeNull()
    expect(plan.share).toBe(0)
  })

  it('serves the global A/B arm to a project on the global prompt, not a 0% sibling', () => {
    const zero = row({ id: 'g-zero', project_id: null, version: 'v2-experiment', is_candidate: true, traffic_percentage: 0, rollout_approved_at: APPROVED, created_at: '2026-12-01T00:00:00Z' })
    const half = row({ id: 'g-half', project_id: null, version: 'v3', is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED, created_at: '2026-10-01T00:00:00Z' })
    // A project with only an unapproved clone of its own (it has rows, but no active one).
    const plan = planPromptSelection([row({ id: 'clone', is_candidate: true })], [zero, globalActive, half], 'stage2')
    expect(plan.baseline?.id).toBe('g-active')
    expect(plan.candidate?.id).toBe('g-half')
    expect(plan.share).toBe(50)
  })

  it('a project with its own active prompt does not take the global arm', () => {
    const own = row({ id: 'own', version: 'mine', is_active: true })
    const half = row({ id: 'g-half', project_id: null, is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED })
    expect(planPromptSelection([own], [globalActive, half], 'stage2')).toMatchObject({ baseline: own, candidate: null, share: 0 })
  })

  it('picks the newest approved candidate whatever the row order', () => {
    const older = row({ id: 'old', is_candidate: true, traffic_percentage: 10, rollout_approved_at: APPROVED, created_at: '2026-10-01T00:00:00Z' })
    const newer = row({ id: 'new', is_candidate: true, traffic_percentage: 20, rollout_approved_at: APPROVED, created_at: '2026-11-01T00:00:00Z' })
    expect(planPromptSelection([older, newer], [globalActive], 'stage2').candidate?.id).toBe('new')
    expect(planPromptSelection([newer, older], [globalActive], 'stage2').candidate?.id).toBe('new')
  })

  it('never splits judge traffic, and skips paused or archived rows', () => {
    const judgeCand = row({ id: 'j', stage: 'judge', is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED })
    expect(planPromptSelection([judgeCand], [globalActive], 'judge').candidate).toBeNull()
    const paused = row({ id: 'p', is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED, rollout_paused: true })
    const archived = row({ id: 'a', is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED, archived_at: APPROVED })
    expect(planPromptSelection([paused, archived], [globalActive], 'stage2').candidate).toBeNull()
  })
})

describe('getPromptForStage', () => {
  it('routes a project on the global prompt to the global arm within its share', async () => {
    const db = makeFakeDb({
      prompt_versions: [
        row({ id: 'g-active', project_id: null, version: 'v1', prompt_template: 'GLOBAL', is_active: true }),
        row({ id: 'g-zero', project_id: null, version: 'v2', prompt_template: 'ZERO', is_candidate: true, rollout_approved_at: APPROVED }),
        row({ id: 'g-half', project_id: null, version: 'v3', prompt_template: 'HALF', is_candidate: true, traffic_percentage: 50, rollout_approved_at: APPROVED }),
      ],
    })
    vi.spyOn(Math, 'random').mockReturnValue(0.2)
    const sel = await getPromptForStage(db as never, P, 'stage2')
    expect(sel).toMatchObject({ promptTemplate: 'HALF', promptVersionId: 'g-half', isCandidate: true })
    vi.spyOn(Math, 'random').mockReturnValue(0.8)
    expect((await getPromptForStage(db as never, P, 'stage2')).promptVersionId).toBe('g-active')
  })

  // The live shape behind "a global stage 2 arm at 50% got 0 calls in 30 days":
  // every project had 0% auto-tune drafts of its own (so the old code never
  // read global candidates), and the 0% global experiment came first in row order.
  it('a project with only its own 0% drafts still reaches the approved global arm', async () => {
    const db = makeFakeDb({
      prompt_versions: [
        row({ id: 'g-active', project_id: null, version: 'v1-baseline', prompt_template: 'GLOBAL', is_active: true, created_at: '2026-04-18T00:48:25Z' }),
        row({ id: 'g-zero', project_id: null, version: 'v2-experiment', prompt_template: 'ZERO', is_candidate: true, rollout_approved_at: APPROVED, created_at: '2026-04-18T00:48:25Z' }),
        row({ id: 'g-half', project_id: null, version: 'v3-visual-layout', prompt_template: 'HALF', is_candidate: true, traffic_percentage: 50, rollout_canary_pct: 50, rollout_approved_at: APPROVED, created_at: '2026-04-23T11:43:22Z' }),
        row({ id: 'auto-1', version: 'v1-baseline-auto-20261025', prompt_template: 'AUTO1', is_candidate: true, created_at: '2026-10-25T07:00:31Z' }),
        row({ id: 'auto-2', version: 'v1-baseline-auto-20261122', prompt_template: 'AUTO2', is_candidate: true, created_at: '2026-11-22T07:00:27Z' }),
      ],
    })
    vi.spyOn(Math, 'random').mockReturnValue(0.2)
    expect(await getPromptForStage(db as never, P, 'stage2')).toMatchObject({ promptVersionId: 'g-half', isCandidate: true })
    vi.spyOn(Math, 'random').mockReturnValue(0.8)
    expect((await getPromptForStage(db as never, P, 'stage2')).promptVersionId).toBe('g-active')
  })

  it('stops serving a candidate given traffic before approvals existed', async () => {
    const db = makeFakeDb({
      prompt_versions: [
        row({ id: 'own', version: 'v1', prompt_template: 'OWN', is_active: true }),
        row({ id: 'auto', version: 'v1-auto', prompt_template: 'AUTO', is_candidate: true, traffic_percentage: 10 }),
      ],
    })
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect((await getPromptForStage(db as never, P, 'stage2')).promptVersionId).toBe('own')
  })
})

describe('the lift rule files a proposal and never promotes', () => {
  const graded = (score: number, evals = 40) => ({ avg_judge_score: score, total_evaluations: evals })

  it('needs 30 grades on both sides and more than 5% lift', () => {
    expect(promotionProposalVerdict({ active: graded(0.6), candidate: graded(0.7) }).propose).toBe(true)
    expect(promotionProposalVerdict({ active: graded(0.6), candidate: graded(0.62) }).propose).toBe(false)
    expect(promotionProposalVerdict({ active: graded(0.6), candidate: graded(0.9, 29) }).propose).toBe(false)
    // An active prompt with no grades is no longer "beaten" by any positive score.
    expect(promotionProposalVerdict({ active: { avg_judge_score: null, total_evaluations: 0 }, candidate: graded(0.9) }).propose).toBe(false)
  })

  it('files one proposal and leaves every prompt row unchanged', async () => {
    const active = row({ id: 'active', version: 'v1', is_active: true, avg_judge_score: 0.6, total_evaluations: 80 })
    const cand = row({ id: 'cand', version: 'v2', is_candidate: true, traffic_percentage: 20, rollout_approved_at: APPROVED, avg_judge_score: 0.75, total_evaluations: 40 })
    const db = makeFakeDb({ prompt_versions: [active, cand], prompt_promotion_proposals: [] }, { autoId: true, partialUniques: { prompt_promotion_proposals: { keys: ['candidate_version_id'], where: (r) => r.status === undefined || r.status === 'open' } } })
    const before = JSON.stringify(db.tables.prompt_versions)
    expect(await fileProposalIfReady(db as never, P, 'stage2')).toMatchObject({ filed: true })
    expect(await fileProposalIfReady(db as never, P, 'stage2')).toMatchObject({ filed: false })
    expect(JSON.stringify(db.tables.prompt_versions)).toBe(before)
    expect(db.tables.prompt_promotion_proposals).toHaveLength(1)
    expect(db.tables.prompt_promotion_proposals![0]).toMatchObject({ candidate_version_id: 'cand', active_version_id: 'active', stage: 'stage2' })
    expect(db.rpcCalls.map((c) => c.fn)).not.toContain('promote_prompt_candidate')
  })

  it('never proposes for the judge stage, even when a judge candidate outscores the active one', async () => {
    // Same shape as the stage2 case above, which files a proposal.
    const active = row({ id: 'j-active', stage: 'judge', version: 'v1', is_active: true, avg_judge_score: 0.6, total_evaluations: 80 })
    const cand = row({ id: 'j-cand', stage: 'judge', version: 'v2', is_candidate: true, traffic_percentage: 20, rollout_approved_at: APPROVED, avg_judge_score: 0.75, total_evaluations: 40 })
    const db = makeFakeDb({ prompt_versions: [active, cand], prompt_promotion_proposals: [] }, { autoId: true })
    expect(await fileProposalIfReady(db as never, P, 'judge')).toEqual({ filed: false, reason: 'The judge never grades its own stage' })
    expect(db.tables.prompt_promotion_proposals).toHaveLength(0)
  })
})

describe('recordPromptResult', () => {
  it('scores the immutable row id when the report has one', async () => {
    const db = makeFakeDb({}, { rpc: () => 1 })
    await recordPromptResult(db as never, 'r1', 'v1-baseline-auto', 0.8, { projectId: P, stage: 'stage1', promptVersionId: 'row-1' })
    expect(db.rpcCalls).toEqual([{ fn: 'record_prompt_judge_score_by_id', args: { p_prompt_version_id: 'row-1', p_project_id: P, p_score: 0.8 } }])
  })

  it('the judge never scores its own stage', async () => {
    const db = makeFakeDb({}, { rpc: () => 1 })
    await recordPromptResult(db as never, 'r1', 'judge-v1', 0.9, { projectId: P, stage: 'judge' })
    expect(db.rpcCalls).toHaveLength(0)
  })
})

describe('rolloutChange', () => {
  const existing = row({ traffic_percentage: 10, is_candidate: true })
  it('traffic up or activate raises; traffic down or deactivate lowers', () => {
    expect(rolloutChange(existing, { trafficPercentage: 20 })).toEqual({ raises: true, lowers: false })
    expect(rolloutChange(existing, { trafficPercentage: 5 })).toEqual({ raises: false, lowers: true })
    expect(rolloutChange(existing, { isActive: true })).toEqual({ raises: true, lowers: false })
    expect(rolloutChange(row({ is_active: true }), { isActive: false })).toEqual({ raises: false, lowers: true })
    expect(rolloutChange(row({ traffic_percentage: 30 }), { isCandidate: true })).toEqual({ raises: true, lowers: false })
  })
})

describe('promptDriftAlerts', () => {
  const w = (week: string, score: number, model = 'claude-sonnet-5-5', n = 10) => ({
    stage: 'stage2', prompt_version_id: 'row-1', prompt_version: 'v2', model, week_start: week, avg_score: score, eval_count: n,
  })

  it('names a drop per version and model in plain words', () => {
    const alerts = promptDriftAlerts([w('2026-11-16', 0.8), w('2026-11-23', 0.6), w('2026-11-16', 0.8, 'gpt-6.1-terra'), w('2026-11-23', 0.79, 'gpt-6.1-terra')])
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ model: 'claude-sonnet-5-5', promptVersion: 'v2', previousScore: 0.8, currentScore: 0.6 })
    expect(alerts[0]!.message).toMatch(/^Deep analysis \(stage 2\) prompt v2 on claude-sonnet-5-5: judge score fell 25% this week/)
  })

  it('needs enough grades in both weeks', () => {
    expect(promptDriftAlerts([w('2026-11-16', 0.8, undefined, 3), w('2026-11-23', 0.4)])).toEqual([])
  })
})
