/**
 * FILE: cursor-review.test.ts
 * PURPOSE: ADR 0140 / ADR 0030 amendment 2026-12-15: a review on Cursor credit answers with the
 *          SAME verdict object the API review validates, or the API review answers. Covers the
 *          answer format naming every schema field, the parser, the step machine, and one review
 *          tick's Cursor turn (off, start, wait, answered, a new head, every fallback).
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'
import { AGENT_PR_REVIEW_SYSTEM_PROMPT, agentPrReviewSchema } from '../../supabase/functions/_shared/fix-review.ts'
import {
  buildCursorReviewPrompt,
  CURSOR_REVIEW_FIELDS,
  CURSOR_REVIEW_TIMEOUT_MS,
  cursorReviewStep,
  extractJsonObject,
  parseCursorReviewReply,
  type CursorReviewState,
} from '../../supabase/functions/_shared/cursor-review.ts'
import type { ReadOnlyRun } from '../../supabase/functions/_shared/cursor-readonly-agent.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({
  routerFlagOn: vi.fn(async () => true),
  pickRoleModel: vi.fn(),
  recordRouterDecision: vi.fn(async () => 'decision-r'),
  markRouterRunFinished: vi.fn(async () => undefined),
}))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: vi.fn(async () => ({ allowed: true, tripped: [] })) }))
vi.mock('../../supabase/functions/_shared/cursor-keys.ts', () => ({ markCursorKeyPaid: vi.fn(async () => undefined) }))

const { cursorReviewTurn } = await import('../../supabase/functions/_shared/cursor-review-db.ts')

const NOW = new Date('2026-12-15T12:00:00Z')
const VERDICT = {
  findings: [{ severity: 'minor', file: 'a.ts', line: 3, issue: 'x', suggested_fix: 'y' }],
  removes_behavior: [],
  scope_creep: false,
  scope_files: null,
  needs_human_decision: null,
  fixes_report: true,
  members: [],
  risk: 'low',
  summary: 'Fixes the null check.',
  verdict: 'merge',
}
const run = (over: Partial<ReadOnlyRun>): ReadOnlyRun => ({ status: 'working', raw: 'RUNNING', runId: 'run-r', result: null, durationMs: null, prUrl: null, ...over })
const state = (over: Partial<CursorReviewState> = {}): CursorReviewState => ({
  status: 'running', model: 'claude-opus-5-5?effort=medium', key_id: 'kenji', agent_id: 'bc-review', run_id: 'run-r', head_sha: 'abc', started_at: new Date(NOW.getTime() - 5 * 60_000).toISOString(), decision_id: 'd', ...over,
})

describe('the answer format', () => {
  it('names every field of the verdict schema the API review validates', () => {
    for (const key of Object.keys(agentPrReviewSchema.shape)) expect(CURSOR_REVIEW_FIELDS).toContain(`"${key}"`)
  })

  it("puts the API review's own instructions and input before the format", () => {
    const p = buildCursorReviewPrompt('SYSTEM RULES', 'THE DIFF')
    expect(p.indexOf('SYSTEM RULES')).toBeLessThan(p.indexOf('THE DIFF'))
    expect(p.indexOf('THE DIFF')).toBeLessThan(p.indexOf('## Your answer'))
  })

  it('tells it how to read the base branch, and never puts an odd branch name in a command', () => {
    expect(buildCursorReviewPrompt('S', 'P', 'main')).toContain('git show origin/main:<path>')
    for (const odd of [null, 'x; rm -rf .', '-x', 'a`b`', 'a$(b)']) expect(buildCursorReviewPrompt('S', 'P', odd)).not.toContain('git show')
    expect(buildCursorReviewPrompt('S', 'P')).toContain('Follow the reported case through the code')
    // It settles doubts by reading only; a check that needs the code to run is named, never done.
    expect(buildCursorReviewPrompt('S', 'P')).toMatch(/run nothing from it: a check that needs the code to run is named in cause_proof_step, never done/)
  })

  it('asks for the proof of a looked-up answer, a check that can be closed, and a suggested answer', () => {
    const api = agentPrReviewSchema.shape
    const text = buildCursorReviewPrompt(AGENT_PR_REVIEW_SYSTEM_PROMPT, 'P')
    expect(text).toContain('state the answer with the file and the line that show it')
    expect(text).toContain('"verify on mobile" does not')
    expect(text).toContain('then the answer you suggest and why')
    // The API review reads the same wishes from the schema's own descriptions.
    expect(api.needs_human_decision.description).toContain('then the answer you suggest and why')
    expect(api.cause_proof_step.description).toContain('the result that would prove or disprove it')
  })
})

describe('parseCursorReviewReply', () => {
  it('reads a fenced or bare JSON verdict through the same schema', () => {
    const fenced = parseCursorReviewReply(`I read the diff.\n\n\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``)
    expect(fenced.ok && fenced.object.verdict).toBe('merge')
    const bare = parseCursorReviewReply(`Verdict: ${JSON.stringify({ ...VERDICT, verdict: 'hold' })} done`)
    expect(bare.ok && bare.object.verdict).toBe('hold')
    expect(extractJsonObject('```json\n{"a":1}\n```\n```json\n{"b":2}\n```')).toBe('{"b":2}')
  })

  it('refuses prose, broken JSON and a verdict outside the schema', () => {
    expect(parseCursorReviewReply('Looks good to me!')).toEqual({ ok: false, why: 'the Cursor reviewer answered without a JSON verdict' })
    expect(parseCursorReviewReply('{"verdict": merge}')).toEqual({ ok: false, why: "the Cursor reviewer's JSON did not parse" })
    const bad = parseCursorReviewReply(JSON.stringify({ ...VERDICT, verdict: 'ship_it' }))
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.why).toMatch(/does not fit the schema \(verdict:/)
    expect(parseCursorReviewReply(null).ok).toBe(false)
  })
})

describe('cursorReviewStep', () => {
  it('answers with a valid verdict, and falls back on anything else', () => {
    expect(cursorReviewStep(state(), run({ status: 'completed', raw: 'FINISHED', result: JSON.stringify(VERDICT) }), NOW)).toMatchObject({ kind: 'answered' })
    expect(cursorReviewStep(state(), run({ status: 'completed', raw: 'FINISHED', result: 'fine' }), NOW)).toMatchObject({ kind: 'fallback' })
    expect(cursorReviewStep(state(), run({ status: 'completed', raw: 'FINISHED', result: JSON.stringify(VERDICT), prUrl: 'https://github.com/o/r/pull/9' }), NOW, 'https://github.com/o/r/pull/7')).toMatchObject({ kind: 'fallback', why: 'the Cursor reviewer opened a pull request, which a review must never do' })
    // Cursor lists the reviewed PR itself (live 2026-12-15): that is not a PR the reviewer opened.
    expect(cursorReviewStep(state(), run({ status: 'completed', raw: 'FINISHED', result: JSON.stringify(VERDICT), prUrl: 'https://github.com/O/R/pull/7/' }), NOW, 'https://github.com/o/r/pull/7')).toMatchObject({ kind: 'answered' })
    expect(cursorReviewStep(state(), run({ status: 'failed', raw: 'ERROR' }), NOW)).toEqual({ kind: 'fallback', why: "the Cursor reviewer's run ended ERROR" })
    expect(cursorReviewStep(state(), run({}), NOW)).toEqual({ kind: 'wait' })
    const old = state({ started_at: new Date(NOW.getTime() - CURSOR_REVIEW_TIMEOUT_MS).toISOString() })
    expect(cursorReviewStep(old, null, NOW)).toEqual({ kind: 'fallback', why: 'the Cursor review did not finish within 30 minutes' })
  })
})

describe('cursorReviewTurn', () => {
  const input = { reviewId: 'rv1', attemptId: 'a1', projectId: 'p1', prUrl: 'https://github.com/o/r/pull/7', repoUrl: 'https://github.com/o/r', headSha: 'abc', baseRef: 'main', system: 'S', prompt: 'P', now: NOW }
  const turnDb = (cursorReview: unknown, error: unknown = null) =>
    createFakeDb((q) => {
      if (q.table === 'fix_reviews') return error ? { error: error as { message: string } } : { data: { cursor_review: cursorReview } }
      if (q.table === 'fix_attempts') return { data: { llm_model: 'gpt-6.3-astra?reasoning=high', external_agent_ref: { key_id: 'kenji' } } }
      return { data: null }
    })
  const pickOk = vi.fn(async () => ({ ok: true as const, source: 'optimiser' as const, role: 'review' as const, spec: 'claude-opus-5-5?effort=medium', modelId: 'claude-opus-5-5', keyId: 'kenji', apiKey: 'crsr_x' }))

  it('is off when the flag is off or the column is not there yet', async () => {
    expect(await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => false })).toEqual({ kind: 'off' })
    expect(await cursorReviewTurn(turnDb(null, { code: '42703', message: 'column cursor_review does not exist' }).db, input, { flagOn: async () => true })).toEqual({ kind: 'off' })
  })

  it("starts a reviewer of another family on the PR's head, on the writer's payer first", async () => {
    const start = vi.fn(async () => ({ agentId: 'bc-review', runId: 'run-r', reused: false }))
    const t = await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => true, pick: pickOk as never, start })
    expect(t.kind).toBe('pending')
    expect(pickOk).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: 'review', writerModel: 'gpt-6.3-astra?reasoning=high', preferKeyId: 'kenji' }))
    const arg = (start.mock.calls[0] as unknown as [Record<string, string>])[0]
    expect(arg.prUrl).toBe('https://github.com/o/r/pull/7')
    expect(arg.seed).toBe('rv1:review:abc:1')
    expect(arg.prompt).toContain('## Your answer')
    expect(t.kind === 'pending' && t.state).toMatchObject({ status: 'running', head_sha: 'abc', agent_id: 'bc-review', decision_id: 'decision-r' })
  })

  it('waits, then answers with the verdict once the run finished', async () => {
    const waiting = await cursorReviewTurn(turnDb(state()).db, input, { flagOn: async () => true, keyFor: async () => 'k', readRun: async () => run({}) })
    expect(waiting.kind).toBe('pending')
    const done = await cursorReviewTurn(turnDb(state()).db, input, { flagOn: async () => true, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: JSON.stringify(VERDICT), durationMs: 90_000 }) })
    expect(done.kind).toBe('answered')
    expect(done.kind === 'answered' && done.object.verdict).toBe('merge')
    expect(done.kind === 'answered' && done.state.status).toBe('answered')
  })

  it('falls back with the reason: an unreadable answer, a reviewer that cannot start, no pick', async () => {
    const bad = await cursorReviewTurn(turnDb(state()).db, input, { flagOn: async () => true, keyFor: async () => 'k', readRun: async () => run({ status: 'completed', raw: 'FINISHED', result: 'LGTM' }) })
    expect(bad).toMatchObject({ kind: 'fallback', why: 'the Cursor reviewer answered without a JSON verdict' })
    const refused = await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => true, pick: pickOk as never, start: async () => { throw new Error('Cursor API 429 rate_limited') } })
    expect(refused).toMatchObject({ kind: 'fallback', state: null })
    expect(refused.kind === 'fallback' && refused.why).toContain('did not start')
    const none = await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => true, pick: (async () => ({ ok: false, role: 'review', why: 'no Cursor account may pay for this run' })) as never })
    expect(none).toEqual({ kind: 'fallback', why: 'no Cursor reviewer: no Cursor account may pay for this run', state: null })
  })

  it("asks the app's safety stops before it starts a reviewer: a paused app gets the API review", async () => {
    const start = vi.fn()
    const t = await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => true, pick: pickOk as never, start, safety: async () => ({ allowed: false, reason: 'Coding agents are paused for this app.' }) })
    expect(t).toEqual({ kind: 'fallback', why: 'no Cursor reviewer: Coding agents are paused for this app.', state: null, hold: { kind: 'paused', reason: 'Coding agents are paused for this app.' } })
    expect(start).not.toHaveBeenCalled()
  })

  it('starts no reviewer in a repo a person must clean first, and says so apart from other fallbacks', async () => {
    const start = vi.fn()
    const at = (reports: { data?: unknown; error?: { message: string } }) =>
      createFakeDb((q) => (q.table === 'reports' ? (reports as never) : { data: q.table === 'fix_reviews' ? { cursor_review: null } : null })).db
    const found = await cursorReviewTurn(at({ data: [{ id: 'ai1', pattern_key: 'ai_scan:agent_autorun_planted:x' }] }), input, { flagOn: async () => true, pick: pickOk as never, start })
    expect(found).toMatchObject({ kind: 'fallback', state: null, hold: { kind: 'repo', reason: expect.stringContaining('Remove it by hand first') } })
    const unread = await cursorReviewTurn(at({ error: { message: 'timeout' } }), input, { flagOn: async () => true, pick: pickOk as never, start })
    expect(unread).toMatchObject({ kind: 'fallback', hold: { kind: 'unread', reason: expect.stringContaining('could not read') } })
    const unchecked = await cursorReviewTurn(turnDb(null).db, input, { flagOn: async () => true, pick: pickOk as never, start, safety: async () => ({ allowed: false, code: 'SAFETY_UNAVAILABLE', reason: 'could not check' }) })
    expect(unchecked).toMatchObject({ kind: 'fallback', hold: { kind: 'unread', reason: 'could not check' } })
    expect(start).not.toHaveBeenCalled()
  })

  it('keeps a fallback for the same head, and starts over on a new head', async () => {
    const same = await cursorReviewTurn(turnDb(state({ status: 'fallback', why: 'timed out' })).db, input, { flagOn: async () => true })
    expect(same).toMatchObject({ kind: 'fallback', why: 'timed out' })
    const start = vi.fn(async () => ({ agentId: 'bc-review-2', runId: null, reused: false }))
    const moved = await cursorReviewTurn(turnDb(state({ head_sha: 'old' })).db, input, { flagOn: async () => true, pick: pickOk as never, start })
    expect(moved.kind).toBe('pending')
    expect((start.mock.calls[0] as unknown as [Record<string, string>])[0].seed).toBe('rv1:review:abc:1')
  })

  // Judge 2026-12-15: a moved head left the old run going and both decisions shared later meter rises.
  it('cancels a review still running on an older head and closes its decision, then starts the new one', async () => {
    const cancel = vi.fn(async () => ({ id: 'run-r' }))
    const start = vi.fn(async () => ({ agentId: 'bc-review-2', runId: 'run-2', reused: false }))
    const { db, queries } = turnDb(state({ head_sha: 'old' }))
    const t = await cursorReviewTurn(db, input, { flagOn: async () => true, keyFor: async () => 'k', pick: pickOk as never, start, cancel })
    expect(cancel).toHaveBeenCalledWith('k', 'bc-review', 'run-r')
    const closed = findQueries(queries, 'model_router_decisions', 'update')
    expect(closed).toHaveLength(1)
    expect(closed[0]!.filters).toEqual(expect.arrayContaining([{ method: 'eq', args: ['id', 'd'] }, { method: 'is', args: ['run_finished_at', null] }]))
    expect(t.kind).toBe('pending')
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('still starts the new review when the old run cannot be cancelled', async () => {
    const start = vi.fn(async () => ({ agentId: 'bc-review-2', runId: 'run-2', reused: false }))
    const t = await cursorReviewTurn(turnDb(state({ head_sha: 'old' })).db, input, { flagOn: async () => true, keyFor: async () => 'k', pick: pickOk as never, start, cancel: async () => { throw new Error('gone') } })
    expect(t.kind).toBe('pending')
  })

  it('does not cancel anything when the running review is on the same head', async () => {
    const cancel = vi.fn(async () => ({}))
    await cursorReviewTurn(turnDb(state()).db, input, { flagOn: async () => true, keyFor: async () => 'k', readRun: async () => run({}), cancel })
    expect(cancel).not.toHaveBeenCalled()
  })

  it('reads the review row for its Cursor state only', async () => {
    const { db, queries } = turnDb(null)
    await cursorReviewTurn(db, input, { flagOn: async () => true, pick: pickOk as never, start: async () => ({ agentId: 'x', runId: null, reused: false }) })
    expect(findQueries(queries, 'fix_reviews', 'select')[0]!.columns).toBe('cursor_review')
  })
})
