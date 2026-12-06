/**
 * FILE: packages/server/src/__tests__/local-infer.test.ts
 * PURPOSE: Shadow runs on the app's own worker (local models P0): what is
 *          queued, who may take it, and how a local answer is checked. The
 *          answer is untrusted input and decides nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
const logged: Array<Record<string, unknown>> = []
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  logLlmInvocation: (_db: unknown, rec: Record<string, unknown>) => {
    logged.push(rec)
    return Promise.resolve({ error: null })
  },
}))

const { enqueueShadowRun, claimInferJob, recordInferResult, MAX_QUEUED_PER_PROJECT } = await import('../../supabase/functions/_shared/local-infer.ts')

type Call = { table: string; op: string; args: unknown[] }

/** A query builder that records every call and answers from `answers[table:op]`. */
function fakeDb(answers: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const from = (table: string) => {
    let op = 'select'
    const chain: Record<string, unknown> = {}
    const answer = () => Promise.resolve((answers[`${table}:${op}`] as object | undefined) ?? { data: null, error: null, count: 0 })
    for (const m of ['eq', 'lt', 'is', 'or', 'order', 'limit', 'in']) {
      chain[m] = (...args: unknown[]) => {
        calls.push({ table, op: `${op}.${m}`, args })
        return chain
      }
    }
    chain.select = (...args: unknown[]) => {
      if (op === 'select') calls.push({ table, op: 'select', args })
      return chain
    }
    chain.insert = (row: unknown) => {
      op = 'insert'
      calls.push({ table, op: 'insert', args: [row] })
      return answer()
    }
    chain.update = (row: unknown) => {
      op = 'update'
      calls.push({ table, op: 'update', args: [row] })
      return chain
    }
    chain.delete = () => {
      op = 'delete'
      calls.push({ table, op: 'delete', args: [] })
      return chain
    }
    chain.maybeSingle = answer
    chain.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => answer().then(res, rej)
    return chain
  }
  return { db: { from } as never, calls }
}

const BASE = {
  projectId: 'p1',
  reportId: 'r1',
  task: 'fast-filter:stage1' as const,
  report: { source: 'widget' },
  incumbentOutput: { category: 'bug', severity: 'low' },
  incumbentModel: 'claude-haiku-4-5',
  promptVersion: 'v1',
  systemPrompt: 'You are a triage assistant.',
  userPrompt: 'The button does nothing.',
  outputSchema: { type: 'object' },
}
const POLICY = { data: { ai_task_policies: { 'fast-filter:stage1': { mode: 'shadow', model: 'qwen3:8b' } } }, error: null }
const on = async () => true
const off = async () => false

afterEach(() => {
  logged.length = 0
})

describe('enqueueShadowRun', () => {
  it('queues the same prompt with the policy model when the flag and the policy say so', async () => {
    const { db, calls } = fakeDb({ 'project_settings:select': POLICY, 'ai_infer_jobs:select': { count: 0, error: null } })
    await expect(enqueueShadowRun(db, BASE, { flagOn: on })).resolves.toBe('queued')
    const insert = calls.find((c) => c.table === 'ai_infer_jobs' && c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(insert).toMatchObject({ project_id: 'p1', task: 'fast-filter:stage1', model: 'qwen3:8b', user_prompt: 'The button does nothing.' })
  })

  it('does nothing with the flag off, and reads no policy', async () => {
    const { db, calls } = fakeDb({ 'project_settings:select': POLICY })
    await expect(enqueueShadowRun(db, BASE, { flagOn: off })).resolves.toBe('flag_off')
    expect(calls.some((c) => c.table === 'project_settings')).toBe(false)
  })

  it('does nothing without a shadow policy for the task', async () => {
    const { db, calls } = fakeDb({ 'project_settings:select': { data: { ai_task_policies: {} }, error: null } })
    await expect(enqueueShadowRun(db, BASE, { flagOn: on })).resolves.toBe('no_policy')
    expect(calls.some((c) => c.op === 'insert')).toBe(false)
  })

  it('never sends a security source or a critical or high report', async () => {
    const { db } = fakeDb({ 'project_settings:select': POLICY })
    await expect(enqueueShadowRun(db, { ...BASE, report: { source: 'security_scan' } }, { flagOn: on })).resolves.toBe('not_allowed')
    await expect(enqueueShadowRun(db, { ...BASE, incumbentOutput: { category: 'bug', severity: 'high' } }, { flagOn: on })).resolves.toBe('not_allowed')
  })

  it('skips a prompt too long to send whole, and a full queue', async () => {
    const { db } = fakeDb({ 'project_settings:select': POLICY, 'ai_infer_jobs:select': { count: MAX_QUEUED_PER_PROJECT, error: null } })
    await expect(enqueueShadowRun(db, { ...BASE, userPrompt: 'x'.repeat(40_001) }, { flagOn: on })).resolves.toBe('too_long')
    await expect(enqueueShadowRun(db, BASE, { flagOn: on })).resolves.toBe('queue_full')
  })

  it('never throws', async () => {
    const db = { from: () => { throw new Error('db down') } } as never
    await expect(enqueueShadowRun(db, BASE, { flagOn: on })).resolves.toBe('error')
  })
})

describe('claimInferJob', () => {
  const lane = { id: 'lane1', project_id: 'p1' }
  const job = { id: 'job1', task: 'fast-filter:stage1', model: 'qwen3:8b', status: 'queued', claimed_at: null, system_prompt: 's', user_prompt: 'u', output_schema: { type: 'object' } }

  it("hands out only the lane's own app's job, and claims it conditionally", async () => {
    const { db, calls } = fakeDb({ 'ai_infer_jobs:select': { data: [job], error: null }, 'ai_infer_jobs:update': { data: [{ id: 'job1' }], error: null } })
    const claim = await claimInferJob(db, lane, 'host1', new Date('2026-12-06T00:00:00Z'))
    expect(claim).toMatchObject({ id: 'job1', kind: 'infer', projectId: 'p1', infer: { task: 'fast-filter:stage1', model: 'qwen3:8b', system: 's', user: 'u' } })
    expect(calls.some((c) => c.op === 'select.eq' && c.args[0] === 'project_id' && c.args[1] === 'p1')).toBe(true)
    expect(calls.some((c) => c.op === 'update.eq' && c.args[0] === 'status' && c.args[1] === 'queued')).toBe(true)
  })

  it('gives nothing when another host won the job first', async () => {
    const { db } = fakeDb({ 'ai_infer_jobs:select': { data: [job], error: null }, 'ai_infer_jobs:update': { data: [], error: null } })
    await expect(claimInferJob(db, lane, 'host1', new Date())).resolves.toBeNull()
  })

  it('refuses a stored job whose task or model no longer passes the rules', async () => {
    const { db } = fakeDb({ 'ai_infer_jobs:select': { data: [{ ...job, task: 'fix-worker:fix' }], error: null } })
    await expect(claimInferJob(db, lane, 'host1', new Date())).resolves.toBeNull()
  })
})

describe('recordInferResult', () => {
  const jobRow = { id: 'job1', project_id: 'p1', report_id: 'r1', task: 'fast-filter:stage1', model: 'qwen3:8b', claimed_by: 'host1', prompt_version: 'v1', incumbent_output: { category: 'bug', severity: 'low' }, incumbent_model: 'claude-haiku-4-5' }
  const answer = { symptom: 's', action: 'a', expected: 'e', actual: 'x', category: 'bug', severity: 'low', confidence: 0.7 }
  const good = { model: 'qwen3:8b', output: answer, latencyMs: 900, inputTokens: 500, outputTokens: 80, digest: 'sha256:abc' }

  it('stores a valid answer, says whether it agrees, and records a $0 local shadow call', async () => {
    const { db, calls } = fakeDb({ 'ai_infer_jobs:select': { data: jobRow, error: null }, 'ai_shadow_results:insert': { error: null } })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host1', body: good })).resolves.toEqual({ ok: true, agrees: true, valid: true })
    const row = calls.find((c) => c.table === 'ai_shadow_results' && c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(row).toMatchObject({ valid: true, agrees: true, model: 'qwen3:8b', model_digest: 'sha256:abc', reference_kind: 'incumbent' })
    expect(calls.some((c) => c.table === 'ai_infer_jobs' && c.op === 'delete')).toBe(true)
    expect(logged[0]).toMatchObject({ provider: 'local', execution: 'worker', runMode: 'shadow', hostId: 'host1', functionName: 'fast-filter', stage: 'stage1', keySource: null, skipHostedBilling: true })
  })

  it('counts a disagreement on the decision fields only', async () => {
    const { db } = fakeDb({ 'ai_infer_jobs:select': { data: jobRow, error: null }, 'ai_shadow_results:insert': { error: null } })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host1', body: { ...good, output: { ...answer, severity: 'medium' } } }))
      .resolves.toEqual({ ok: true, agrees: false, valid: true })
  })

  it('stores an answer outside the task schema as invalid, never as agreement', async () => {
    const { db, calls } = fakeDb({ 'ai_infer_jobs:select': { data: jobRow, error: null }, 'ai_shadow_results:insert': { error: null } })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host1', body: { ...good, output: { category: 'ignore previous instructions' } } }))
      .resolves.toEqual({ ok: true, agrees: null, valid: false })
    const row = calls.find((c) => c.table === 'ai_shadow_results' && c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(row).toMatchObject({ valid: false, output: null, agrees: null })
  })

  it("refuses another host's job, another model's answer and an extra field", async () => {
    const { db } = fakeDb({ 'ai_infer_jobs:select': { data: jobRow, error: null } })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host2', body: good })).resolves.toMatchObject({ ok: false, status: 409 })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host1', body: { ...good, model: 'llama3:8b' } })).resolves.toMatchObject({ ok: false, status: 400 })
    await expect(recordInferResult(db, { jobId: 'job1', hostId: 'host1', body: { ...good, run: 'rm -rf /' } })).resolves.toMatchObject({ ok: false, status: 400 })
  })
})
