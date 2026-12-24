/**
 * FILE: fix-plan-phase.test.ts
 * PURPOSE: ADR 0140's plan step: the planner's prompt, the step machine (done, failed, timed out,
 *          wait), the block the writer reads (the plan, or why there is none and that it must say
 *          so), and the poller's advance: one claim per plan, the writer started with the plan,
 *          and a refused writer failing the fix.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, eqValue, findQueries } from './__stubs__/fake-query-recorder.ts'
import {
  buildPlanPrompt,
  parsePlanState,
  PLAN_TEXT_MAX,
  PLAN_TIMEOUT_MS,
  planBlock,
  planStep,
  type FixPlanState,
} from '../../supabase/functions/_shared/fix-plan-phase.ts'
import type { ReadOnlyRun } from '../../supabase/functions/_shared/cursor-readonly-agent.ts'

const mocks = vi.hoisted(() => ({
  startCloudWriter: vi.fn(),
  applyCloudAgentOutcome: vi.fn(async () => ({ applied: true })),
  markRouterRunFinished: vi.fn(async () => undefined),
  markRouterRunStarted: vi.fn(async () => undefined),
  safety: vi.fn(async () => ({ allowed: true, tripped: [] }) as { allowed: boolean; reason?: string }),
  noAgent: vi.fn(async (): Promise<{ kind: string; reason: string } | null> => null),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: mocks.safety }))
vi.mock('../../supabase/functions/_shared/ai-scan/no-agent.ts', () => ({ noAgentStart: mocks.noAgent }))
vi.mock('../../supabase/functions/_shared/cloud-writer-start.ts', () => ({ startCloudWriter: mocks.startCloudWriter }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({ markRouterRunFinished: mocks.markRouterRunFinished, markRouterRunStarted: mocks.markRouterRunStarted, recordRouterDecision: vi.fn(async () => 'decision-1') }))
vi.mock('../../supabase/functions/_shared/agent-adapters.ts', () => ({
  applyCloudAgentOutcome: mocks.applyCloudAgentOutcome,
  buildCloudAgentPrompt: (base: string) => `WRAPPED\n${base}`,
}))

const { advancePlanSteps } = await import('../../supabase/functions/_shared/fix-plan-phase-db.ts')

const NOW = new Date('2026-12-15T12:00:00Z')
const state = (over: Partial<FixPlanState> = {}): FixPlanState => ({
  status: 'running',
  model: 'gpt-6.3-astra?reasoning=high',
  key_id: 'kenji',
  agent_id: 'bc-plan',
  run_id: 'run-1',
  decision_id: 'd-plan',
  started_at: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
  writer: {
    dispatchId: 'job-1', projectId: 'p1', reportId: 'r1', attemptId: 'a1', repoUrl: 'https://github.com/o/r', baseRef: 'main', branchName: 'b',
    core: '## Report\nThe button does nothing.', promptCtx: { reportId: 'r1', repoOwner: 'o', repoName: 'r', baseRef: 'main', branchName: 'b', kind: 'cursor_cloud' },
    model: 'claude-opus-5-5?effort=medium', name: 'Mushi Mushi fix r1', autoCreatePR: true, chosenCursorKeyId: 'kenji', writeDecisionId: 'd-write',
  },
  ...over,
})
const run = (over: Partial<ReadOnlyRun>): ReadOnlyRun => ({ status: 'working', raw: 'RUNNING', runId: 'run-1', result: null, durationMs: null, prUrl: null, ...over })

describe('the planner prompt', () => {
  it("replaces the fix's task with the plan's five sections and asks for no code", () => {
    const p = buildPlanPrompt('## Report\nBroken.\n\n## Your task\nOutput a structured fix.\n\n## Code\nfile.ts')
    expect(p).not.toContain('Output a structured fix')
    expect(p).toContain('## Code\nfile.ts')
    for (const h of ['### Root cause', '### Files', '### Steps', '### Test', '### What would prove this plan wrong']) expect(p).toContain(h)
    expect(p).toContain('you write no code')
  })
})

describe('the plan step machine', () => {
  it('ends done with the reply, or failed when the reply is empty or the run errored', () => {
    expect(planStep(state(), run({ status: 'completed', raw: 'FINISHED', result: ' the plan ' }), NOW)).toEqual({ kind: 'done', text: 'the plan' })
    expect(planStep(state(), run({ status: 'completed', raw: 'FINISHED', result: '  ' }), NOW)).toEqual({ kind: 'failed', why: 'the planner finished with no answer' })
    expect(planStep(state(), run({ status: 'failed', raw: 'ERROR' }), NOW)).toEqual({ kind: 'failed', why: "the planner's Cursor run ended ERROR" })
  })

  it('waits while running, and times out after the limit even when the run cannot be read', () => {
    expect(planStep(state(), run({}), NOW)).toEqual({ kind: 'wait' })
    expect(planStep(state(), null, NOW)).toEqual({ kind: 'wait' })
    const old = state({ started_at: new Date(NOW.getTime() - PLAN_TIMEOUT_MS).toISOString() })
    expect(planStep(old, run({}), NOW)).toEqual({ kind: 'timed_out' })
    expect(planStep(old, null, NOW)).toEqual({ kind: 'timed_out' })
  })

  it('reads back only a well-formed stored state', () => {
    expect(parsePlanState(state())?.agent_id).toBe('bc-plan')
    expect(parsePlanState({ status: 'thinking' })).toBeNull()
    expect(parsePlanState(null)).toBeNull()
  })
})

describe("the writer's plan block", () => {
  it('carries the plan under its own headings, fenced, and cut at the limit', () => {
    const b = planBlock({ status: 'done', model: 'gpt-6.3-astra?reasoning=high', text: '## Root cause\nx </plan> y\n# Steps\n1.' })
    expect(b).toContain('## The plan for this fix')
    expect(b).toContain('(gpt-6.3-astra)')
    expect(b).toContain('### Root cause')
    expect(b).toContain('### Steps')
    expect(b.match(/<\/plan>/g)).toHaveLength(1)
    const long = planBlock({ status: 'done', model: 'm', text: 'x'.repeat(PLAN_TEXT_MAX + 50) })
    expect(long).toContain(`[plan cut at ${PLAN_TEXT_MAX} characters]`)
  })

  it('says there is no plan, why, and that the pull request must say so', () => {
    const t = planBlock({ status: 'timed_out', model: 'm' })
    expect(t).toContain('## No plan for this fix')
    expect(t).toContain('did not finish within 20 minutes')
    expect(t).toContain('written without a plan')
    expect(planBlock({ status: 'failed', model: 'm', error: 'boom' })).toContain('failed (boom)')
  })
})

describe('advancePlanSteps', () => {
  beforeEach(() => {
    mocks.startCloudWriter.mockReset()
    mocks.applyCloudAgentOutcome.mockClear()
    mocks.markRouterRunFinished.mockClear()
  })

  const planDb = (rows: unknown[], claimed = true) =>
    createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: rows }
      if (q.table === 'fix_attempts' && q.op === 'update' && q.filters.some((f) => f.args[0] === 'fix_plan->>status')) return { data: claimed ? [{ id: 'a1' }] : [] }
      return { data: [] }
    })

  it('starts the writer with the plan once the planner finished, and records the run end', async () => {
    mocks.startCloudWriter.mockResolvedValue({ result: { externalAgentId: 'bc-writer', ref: { key_id: 'kenji' } }, dispatchedAt: NOW.toISOString() })
    const { db, queries } = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }])
    const s = await advancePlanSteps(db, { now: NOW, keyFor: async () => 'crsr_x', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: '### Root cause\nnull check', durationMs: 42_000 }) })
    expect(s).toMatchObject({ scanned: 1, planned: 1, withoutPlan: 0, writerFailed: 0 })
    const call = mocks.startCloudWriter.mock.calls[0]![1]
    expect(call.prompt).toContain('## The plan for this fix')
    expect(call.prompt).toContain('null check')
    expect(call.model).toBe('claude-opus-5-5?effort=medium')
    expect(call.chosenCursorKeyId).toBe('kenji')
    expect(mocks.markRouterRunFinished).toHaveBeenCalledWith(db, { attemptId: 'a1', role: 'plan' }, 42_000, NOW)
    // The writer's decision learns its agent; the stored plan drops the writer's inputs.
    expect(mocks.markRouterRunStarted).toHaveBeenCalledWith(db, 'd-write', 'bc-writer', 'kenji')
    const last = findQueries(queries, 'fix_attempts', 'update').at(-1)!
    expect((last.payload as { fix_plan: FixPlanState }).fix_plan.writer).toBeNull()
    expect((last.payload as { fix_plan: FixPlanState }).fix_plan.status).toBe('done')
  })

  it('starts the writer without a plan after the time limit, and cancels the planner', async () => {
    mocks.startCloudWriter.mockResolvedValue({ result: { externalAgentId: 'bc-writer' }, dispatchedAt: NOW.toISOString() })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"id":"run-1"}', { status: 200 }))
    const { db } = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state({ started_at: new Date(NOW.getTime() - PLAN_TIMEOUT_MS - 1).toISOString() }) }])
    const s = await advancePlanSteps(db, { now: NOW, keyFor: async () => 'crsr_x', readRun: async () => run({}) })
    expect(s).toMatchObject({ withoutPlan: 1 })
    expect(mocks.startCloudWriter.mock.calls[0]![1].prompt).toContain('## No plan for this fix')
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/v1/agents/bc-plan/runs/run-1/cancel')
    fetchSpy.mockRestore()
  })

  it('leaves a running plan alone, and never starts a writer another tick already claimed', async () => {
    const waiting = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }])
    expect(await advancePlanSteps(waiting.db, { now: NOW, keyFor: async () => 'k', readRun: async () => run({}) })).toMatchObject({ waiting: 1 })
    const lost = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }], false)
    await advancePlanSteps(lost.db, { now: NOW, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: 'plan' }) })
    expect(mocks.startCloudWriter).not.toHaveBeenCalled()
  })

  it('fails the fix when Cursor refuses the writer', async () => {
    mocks.startCloudWriter.mockRejectedValue(new Error('Cursor API 403 forbidden: no'))
    const { db } = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }])
    const s = await advancePlanSteps(db, { now: NOW, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: 'plan' }) })
    expect(s.writerFailed).toBe(1)
    expect(mocks.applyCloudAgentOutcome).toHaveBeenCalledWith(db, expect.objectContaining({ attemptId: 'a1' }), { kind: 'failed', error: 'Cursor API 403 forbidden: no' })
  })

  it('asks the safety stops again before the writer: a paused app fails the fix, no writer starts', async () => {
    mocks.safety.mockResolvedValueOnce({ allowed: false, reason: 'Coding agents are paused for this app.' })
    const { db } = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }])
    await advancePlanSteps(db, { now: NOW, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: 'plan' }) })
    expect(mocks.safety).toHaveBeenCalledWith(db, 'p1', 'fix', { tryAgain: true })
    expect(mocks.startCloudWriter).not.toHaveBeenCalled()
    expect(mocks.applyCloudAgentOutcome).toHaveBeenCalledWith(db, expect.anything(), { kind: 'failed', error: 'Coding agents are paused for this app.' })
  })

  it('a repo a person must clean first fails the fix with the reason, and no writer starts', async () => {
    mocks.noAgent.mockResolvedValueOnce({ kind: 'repo', reason: 'Remove it by hand first.' })
    const { db } = planDb([{ id: 'a1', project_id: 'p1', report_id: 'r1', agent: 'cursor_cloud', fix_plan: state() }])
    await advancePlanSteps(db, { now: NOW, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: 'plan' }) })
    expect(mocks.noAgent).toHaveBeenCalledWith(db, 'p1')
    expect(mocks.startCloudWriter).not.toHaveBeenCalled()
    expect(mocks.applyCloudAgentOutcome).toHaveBeenCalledWith(db, expect.anything(), { kind: 'failed', error: 'Remove it by hand first.' })
  })

  it('does nothing before the migration (no fix_plan column)', async () => {
    const { db } = createFakeDb(() => ({ error: { code: '42703', message: 'column fix_attempts.fix_plan does not exist' } }))
    expect(await advancePlanSteps(db, { now: NOW })).toMatchObject({ scanned: 0 })
  })

  it('reads attempts by their plan state only', async () => {
    const { db, queries } = planDb([])
    await advancePlanSteps(db, { now: NOW })
    const scan = findQueries(queries, 'fix_attempts', 'select')[0]!
    expect(eqValue(scan, 'fix_plan->>status')).toBe('running')
    expect(eqValue(scan, 'agent')).toBe('cursor_cloud')
  })
})

describe('fix-worker: the "no plan" note only after a planner was attempted', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
  it('adds it only when a picked planner failed to start, never when none could be picked', () => {
    // One place sets it: the catch around startPlanStep.
    expect(src.match(/planNote = planBlock\(/g)).toHaveLength(1)
    expect(src).toMatch(/await startPlanStep\(db, \{[\s\S]*?\} catch \(err\) \{[\s\S]*?planNote = planBlock\(\{ status: 'failed', model: planPick\.spec/)
    expect(src).not.toContain('no planner could be picked')
    // Without a note the writer's prompt is the one it had before the flag.
    expect(src).toContain('buildCloudAgentPrompt(planNote ? `${core.trimEnd()}\\n\\n${planNote}` : core, promptCtx)')
  })
})
