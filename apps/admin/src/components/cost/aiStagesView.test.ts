import { describe, expect, it } from 'vitest'
import { formatMs, shadowVerdict, stageTableRows, taskLabel, whereLabel, type ShadowRow, type StageRow } from './aiStagesView'

const stage = (over: Partial<StageRow>): StageRow => ({ function_name: 'fast-filter', stage: 'stage1', calls: 10, failed: 0, cost_usd: 0.01, unpriced: 0, p50_ms: 4100, p95_ms: 9000, models: ['claude-haiku-4-5'], local_calls: 0, ...over })
const shadow = (over: Partial<ShadowRow>): ShadowRow => ({ task: 'fast-filter:stage1', model: 'qwen3:8b', runs: 0, valid_runs: 0, compared: 0, agreed: 0, p50_ms: null, p95_ms: null, last_at: null, lowerBound: null, enough: false, floor: 0.85, ...over })

describe('aiStagesView', () => {
  it('names tasks in plain words and keeps unknown keys as they are', () => {
    expect(taskLabel('fast-filter:stage1')).toBe('Quick check')
    expect(taskLabel('rag:embedding')).toBe('Embeddings (rag)')
    expect(taskLabel('nl-query:planner')).toBe('nl-query:planner')
  })

  it('formats durations and where a task ran', () => {
    expect(formatMs(840)).toBe('840 ms')
    expect(formatMs(4100)).toBe('4.1 s')
    expect(formatMs(null)).toBe('–')
    expect(whereLabel(stage({}))).toBe('Cloud')
    expect(whereLabel(stage({ local_calls: 10 }))).toBe('Local')
    expect(whereLabel(stage({ local_calls: 3 }))).toBe('Cloud and local (3 local)')
  })

  it('says agreement, never accuracy, and how many more runs a suggestion needs', () => {
    expect(shadowVerdict(shadow({}), 35)).toBe('No shadow runs yet')
    expect(shadowVerdict(shadow({ runs: 12, compared: 12, agreed: 11, lowerBound: 0.66 }), 35)).toBe('Agrees on 11 of 12 (at least 66%, 90% sure). 23 more needed before Mushi Mushi suggests anything.')
    expect(shadowVerdict(shadow({ runs: 40, compared: 40, agreed: 39, lowerBound: 0.88, enough: true }), 35)).toMatch(/clears the 85% bar. Switching stays your decision./)
    expect(shadowVerdict(shadow({ runs: 40, compared: 40, agreed: 30, lowerBound: 0.66, enough: true }), 35)).toMatch(/under the 85% bar. Keep the cloud model./)
    for (const s of [shadow({}), shadow({ compared: 40, agreed: 40, lowerBound: 0.94, enough: true })]) expect(shadowVerdict(s, 35)).not.toMatch(/accura/i)
  })

  it('puts shadow evidence beside its task, costliest task first', () => {
    const rows = stageTableRows({
      stages: [stage({ cost_usd: 0.1 }), stage({ function_name: 'agent-pr-review', stage: 'pr_review', cost_usd: 27.6 })],
      shadow: [shadow({ runs: 3 }), shadow({ task: 'classify-report:stage2', runs: 1 })],
    })
    expect(rows.map((r) => r.key)).toEqual(['agent-pr-review:pr_review', 'fast-filter:stage1', 'classify-report:stage2'])
    expect(rows[1]!.shadow).toHaveLength(1)
    expect(rows[2]!.stage).toBeNull()
  })
})
