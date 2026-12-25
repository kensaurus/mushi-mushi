import { describe, expect, it } from 'vitest'
import { formatMs, stageTableRows, taskLabel, whereLabel, type StageRow } from './aiStagesView'

const stage = (over: Partial<StageRow>): StageRow => ({ function_name: 'fast-filter', stage: 'stage1', calls: 10, failed: 0, cost_usd: 0.01, unpriced: 0, p50_ms: 4100, p95_ms: 9000, models: ['claude-haiku-4-5'], local_calls: 0, ...over })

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

  it('puts the costliest task first', () => {
    const rows = stageTableRows({ stages: [stage({ cost_usd: 0.1 }), stage({ function_name: 'agent-pr-review', stage: 'pr_review', cost_usd: 27.6 })] })
    expect(rows.map((r) => r.key)).toEqual(['agent-pr-review:pr_review', 'fast-filter:stage1'])
  })
})
