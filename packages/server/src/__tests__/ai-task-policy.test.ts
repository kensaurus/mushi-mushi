/**
 * FILE: packages/server/src/__tests__/ai-task-policy.test.ts
 * PURPOSE: Pin which tasks a local model may ever run (lead decision 6,
 *          2026-12-06), the closed settings parser, the agreement rule and the
 *          Beta(1,3) p10 trust bound.
 */
import { describe, expect, it } from 'vitest'
import {
  agreesWithIncumbent,
  betaLowerBound,
  LOCAL_TASKS,
  mayRunLocally,
  NEVER_LOCAL_TASKS,
  parseAiTaskPolicies,
  shadowModelFor,
} from '../../supabase/functions/_shared/ai-task-policy.ts'

describe('parseAiTaskPolicies', () => {
  it('accepts a shadow policy for each of the four local tasks', () => {
    for (const task of LOCAL_TASKS) {
      expect(parseAiTaskPolicies({ [task]: { mode: 'shadow', model: 'qwen3:8b' } })).toEqual({ ok: true, value: { [task]: { mode: 'shadow', model: 'qwen3:8b' } } })
    }
  })

  it('never lets the PR review, a fix or the judge run locally', () => {
    for (const task of NEVER_LOCAL_TASKS) {
      const r = parseAiTaskPolicies({ [task]: { mode: 'shadow', model: 'qwen3:8b' } })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toMatch(/never runs on a local model/)
    }
  })

  it('refuses an unknown task, a live local mode (P1), an extra field and a bad tag', () => {
    expect(parseAiTaskPolicies({ 'nl-query:planner': { mode: 'shadow', model: 'qwen3:8b' } }).ok).toBe(false)
    expect(parseAiTaskPolicies({ 'fast-filter:stage1': { mode: 'local', model: 'qwen3:8b' } }).ok).toBe(false)
    expect(parseAiTaskPolicies({ 'fast-filter:stage1': { mode: 'shadow', model: 'qwen3:8b', baseUrl: 'http://10.0.0.2:11434' } }).ok).toBe(false)
    for (const bad of ['', '../etc', 'http://x', 'a b', '-rm']) {
      expect(parseAiTaskPolicies({ 'fast-filter:stage1': { mode: 'shadow', model: bad } }).ok, bad).toBe(false)
    }
  })

  it('reads null and an empty object as every task on cloud', () => {
    expect(parseAiTaskPolicies(null)).toEqual({ ok: true, value: {} })
    expect(parseAiTaskPolicies({})).toEqual({ ok: true, value: {} })
    expect(parseAiTaskPolicies([]).ok).toBe(false)
  })

  it('reads a stored value that no longer parses as cloud', () => {
    expect(shadowModelFor({ 'fix-worker:fix': { mode: 'shadow', model: 'x' } }, 'fast-filter:stage1')).toBeNull()
    expect(shadowModelFor({ 'fast-filter:stage1': { mode: 'cloud', model: 'qwen3:8b' } }, 'fast-filter:stage1')).toBeNull()
    expect(shadowModelFor({ 'fast-filter:stage1': { mode: 'shadow', model: 'qwen3:8b' } }, 'fast-filter:stage1')).toBe('qwen3:8b')
  })
})

describe('mayRunLocally', () => {
  it('keeps security sources and critical or high reports on the incumbent', () => {
    expect(mayRunLocally({ source: 'security_check' }, { severity: 'low' })).toBe(false)
    expect(mayRunLocally({ source: 'ai_scan' }, { severity: 'low' })).toBe(false)
    expect(mayRunLocally({ source: 'widget' }, { severity: 'critical' })).toBe(false)
    expect(mayRunLocally({ source: 'widget' }, { severity: 'high' })).toBe(false)
    expect(mayRunLocally({ source: 'widget' }, { severity: 'medium' })).toBe(true)
  })
})

describe('agreesWithIncumbent', () => {
  it('compares only the decision fields', () => {
    const a = { category: 'bug', severity: 'low', symptom: 'one wording' }
    expect(agreesWithIncumbent('fast-filter:stage1', a, { category: 'bug', severity: 'low', symptom: 'other wording' })).toBe(true)
    expect(agreesWithIncumbent('fast-filter:stage1', a, { category: 'slow', severity: 'low' })).toBe(false)
  })

  it('never counts a missing answer as agreement or disagreement', () => {
    expect(agreesWithIncumbent('fast-filter:stage1', { category: 'bug' }, { category: 'bug', severity: 'low' })).toBeNull()
    expect(agreesWithIncumbent('fast-filter:stage1', null, { category: 'bug', severity: 'low' })).toBeNull()
    expect(agreesWithIncumbent('intelligence-report:digest', { text: 'a' }, { text: 'a' })).toBeNull()
  })
})

describe('betaLowerBound (Beta(1,3) p10)', () => {
  it('matches the house table (determinism research §3.3)', () => {
    expect(betaLowerBound(5, 5)).toBeCloseTo(0.462, 2)
    expect(betaLowerBound(10, 10)).toBeCloseTo(0.64, 2)
    expect(betaLowerBound(18, 20)).toBeCloseTo(0.68, 2)
    expect(betaLowerBound(2, 8)).toBeCloseTo(0.10, 2)
  })

  it('needs 35 items at 95% to clear 0.80, the recommendation minimum', () => {
    expect(betaLowerBound(33, 35)).toBeGreaterThanOrEqual(0.8)
    expect(betaLowerBound(32, 34)).toBeLessThan(0.8)
  })
})
