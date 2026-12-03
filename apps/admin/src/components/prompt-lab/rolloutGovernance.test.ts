/**
 * ADR 0089: a prompt version reaches reports only after an owner or admin
 * approved it, backed by a golden-set check of its exact text. The console
 * must say so: a share set without approval is "waiting for approval", not
 * "testing", and the approval dialog only offers a plain approve when the
 * check passed against the prompt in use.
 */
import { describe, expect, it } from 'vitest'
import type { PromptVersion } from './types'
import { effectiveTraffic, servingShare, stepTest } from './promptLabCounts'
import { versionState } from './VersionStateMark'
import { stageVerdict } from './PromptScoreboard'
import {
  CHECK_MAX_AGE_DAYS,
  latestRunByVersion,
  rolloutApprovalState,
  trafficNeedsApproval,
  type PromptEvalRun,
} from './rolloutApproval'
import { changeWords, promptDriftRows, type WeeklyPromptScore } from './promptDrift'

function v(version: string, extra: Partial<PromptVersion> = {}): PromptVersion {
  return {
    id: version, project_id: 'p1', stage: 'stage2', version, prompt_template: '',
    is_active: false, is_candidate: false, traffic_percentage: 0, avg_judge_score: null, total_evaluations: 0,
    cost_usd_total: 0, avg_cost_usd: null, created_at: '', updated_at: '', ...extra,
  }
}

const NOW = Date.parse('2026-12-02T12:00:00Z')

function run(extra: Partial<PromptEvalRun> = {}): PromptEvalRun {
  return {
    id: 'run-1', prompt_version_id: 'cand', content_hash: 'h1', stage: 'stage2', version: 'cand',
    model: 'claude-sonnet-5-5', case_count: 12, passed_count: 11, score: 0.92, min_score: 0.7,
    baseline_version: 'v1', baseline_score: 0.9, passed: true, created_at: '2026-12-01T12:00:00Z', ...extra,
  }
}

describe('an unapproved share serves nothing', () => {
  const active = v('v1', { is_active: true, traffic_percentage: 100, avg_judge_score: 0.7 })
  const unapproved = v('cand', { is_candidate: true, traffic_percentage: 10, rollout_approved_at: null, avg_judge_score: 0.8 })
  const approved = v('cand', { is_candidate: true, traffic_percentage: 10, rollout_approved_at: '2026-12-01T00:00:00Z', avg_judge_score: 0.8 })

  it('counts an unapproved test as not started', () => {
    expect(servingShare(unapproved)).toBe(0)
    expect(stepTest([active, unapproved]).state).toBe('not_started')
    expect(effectiveTraffic(active, [active, unapproved])).toBe(100)
  })

  it('counts an approved test as running', () => {
    expect(servingShare(approved)).toBe(10)
    expect(stepTest([active, approved]).state).toBe('running_graded')
    expect(effectiveTraffic(active, [active, approved])).toBe(90)
  })

  it('names the state in plain words', () => {
    expect(versionState(unapproved)).toEqual({ label: 'Waiting for approval', tone: 'warn' })
    expect(versionState(approved)).toEqual({ label: 'Testing', tone: 'info' })
    expect(stageVerdict({ stage: 'stage2', active, candidate: unapproved }).text)
      .toBe('Waiting for approval: gets no reports yet')
  })
})

describe('rolloutApprovalState', () => {
  const cand = { id: 'cand', content_hash: 'h1' }

  it('a passing check of this exact text approves without a reason', () => {
    const s = rolloutApprovalState(cand, run(), NOW)
    expect(s).toMatchObject({ status: 'passed', needsReason: false, evalRunId: 'run-1' })
    expect(s.line).toBe('Check passed: 0.92 on 11 of 12 cases; the prompt in use scored 0.90.')
  })

  it('no check, a check of other text, or an old check needs an owner reason', () => {
    expect(rolloutApprovalState(cand, undefined, NOW)).toMatchObject({ status: 'none', needsReason: true, evalRunId: null })
    expect(rolloutApprovalState(cand, run({ content_hash: 'other' }), NOW)).toMatchObject({ status: 'none', needsReason: true })
    const old = new Date(NOW - (CHECK_MAX_AGE_DAYS + 1) * 86_400_000).toISOString()
    expect(rolloutApprovalState(cand, run({ created_at: old }), NOW)).toMatchObject({ status: 'stale', needsReason: true, evalRunId: null })
  })

  it('a check below the prompt in use, or below the floor, needs a reason and says why', () => {
    const behind = rolloutApprovalState(cand, run({ score: 0.85, passed: false }), NOW)
    expect(behind).toMatchObject({ status: 'failed', needsReason: true, evalRunId: 'run-1' })
    expect(behind.line).toContain('below the prompt in use (0.90)')
    const floor = rolloutApprovalState(cand, run({ score: 0.5, baseline_score: null, passed: false }), NOW)
    expect(floor.line).toContain('below the floor of 0.70')
  })

  it('keeps the newest run per version', () => {
    const m = latestRunByVersion([run({ id: 'a', created_at: '2026-11-01T00:00:00Z' }), run({ id: 'b' }), run({ id: 'c', prompt_version_id: null })])
    expect(m.get('cand')?.id).toBe('b')
    expect(m.size).toBe(1)
  })

  it('raising a share needs approval, lowering it does not', () => {
    expect(trafficNeedsApproval(0, 10)).toBe(true)
    expect(trafficNeedsApproval(10, 50)).toBe(true)
    expect(trafficNeedsApproval(50, 10)).toBe(false)
    expect(trafficNeedsApproval(10, 0)).toBe(false)
  })
})

describe('promptDriftRows', () => {
  const w = (version: string, model: string, week: string, score: number, n = 8): WeeklyPromptScore => ({
    stage: 'stage2', prompt_version_id: version, prompt_version: version, model, week_start: week, avg_score: score, eval_count: n,
  })

  it('one row per version and model, newest week against the one before', () => {
    const rows = promptDriftRows([
      w('v1', 'claude-sonnet-5-5', '2026-11-16', 0.8),
      w('v1', 'claude-sonnet-5-5', '2026-11-23', 0.7),
      w('v1', 'gpt-6.1-terra', '2026-11-23', 0.75),
    ])
    expect(rows).toHaveLength(2)
    const sonnet = rows.find((r) => r.model === 'claude-sonnet-5-5')!
    expect(sonnet).toMatchObject({ latestScore: 0.7, previousScore: 0.8, change: -0.1 })
    expect(changeWords(sonnet.change)).toBe('down 0.10')
    expect(changeWords(rows.find((r) => r.model === 'gpt-6.1-terra')!.change)).toBe('first week')
    expect(changeWords(0.001)).toBe('no change')
  })
})
