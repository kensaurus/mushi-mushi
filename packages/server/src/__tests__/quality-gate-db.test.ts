/**
 * FILE: packages/server/src/__tests__/quality-gate-db.test.ts
 * PURPOSE: The stored side of the quality gate (ADR 0102): the gate is off
 *          until its columns exist, a fresh verdict for the same head is
 *          reused, a new one names the model from the claim that made the fix
 *          (and backfills an empty fix_attempts.llm_model), and a person's
 *          approval is kept on re-check. qualityDecision answers every merge
 *          path by the app's mode; a model's stored holds can demote it.
 */

import { describe, expect, it } from 'vitest'
import { evaluateFixQuality, modelRecordFor, qualityDecision, QUALITY_RECHECK_MS } from '../../supabase/functions/_shared/quality-gate-db.ts'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const NOW = new Date('2026-12-04T03:00:00Z')
const HEAD = 'abcdef1234567890'
const attempt = { id: 'f1', project_id: 'p1', branch: 'mushi/fix-1', llm_model: null }
const uiFiles = async () => ({ files: [{ filename: 'src/Card.tsx', patch: '@@ -1 +1 @@\n+<p className="text-fg">Hi</p>' }], complete: true })

function db(opts: { policyError?: string; existing?: Record<string, unknown> | null; mode?: string; history?: Array<{ fix_attempt_id: string; verdict: string }>; review?: string } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'project_settings') {
      if (opts.policyError) return { data: null, error: { code: opts.policyError, message: 'column does not exist' } }
      return { data: { quality_gate_mode: opts.mode ?? 'block', quality_ui_models: ['grok-4.7-*'], quality_score_drop: 1, quality_require_screens: false, quality_banned_patterns: [] } }
    }
    // The model's record: a select by model (no head filter).
    if (q.table === 'fix_quality_checks' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'model')) return { data: opts.history ?? [] }
    if (q.table === 'fix_quality_checks' && q.op === 'select') return { data: opts.existing ?? null }
    if (q.table === 'fix_reviews') return { data: opts.review ? [{ verdict: opts.review, completed_at: '2026-12-04T02:00:00Z' }] : [] }
    if (q.table === 'fix_quality_checks' && q.op === 'upsert') return { data: { ...(q.payload as Record<string, unknown>), approved_at: opts.existing?.approved_at ?? null, approved_by: null } }
    if (q.table === 'work_claims') return { data: [{ model: 'composer-2.5', agent: 'cursor', lane_id: 'l1' }] }
    if (q.table === 'work_lanes') return { data: { name: 'solo-boss' } }
    if (q.table === 'ux_runs') return { data: [] }
    return { data: null }
  })
}

describe('evaluateFixQuality', () => {
  it('is off (null) until the policy columns exist, so Decide for me behaves as before', async () => {
    const { db: d } = db({ policyError: '42703' })
    expect(await evaluateFixQuality(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })).toBeNull()
  })

  it('names the model from the claim, stores the verdict for the head, and backfills the fix model', async () => {
    const { db: d, queries } = db()
    const out = await evaluateFixQuality(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })
    expect(out!.quality.verdict).toBe('needs_you')
    expect(out!.quality.model).toBe('composer-2.5')
    const up = findQueries(queries, 'fix_quality_checks', 'upsert')[0]
    expect(up.payload).toMatchObject({ fix_attempt_id: 'f1', head_sha: HEAD, verdict: 'needs_you', ui_touched: true, model: 'composer-2.5', agent: 'cursor' })
    // approved_* are not in the row, so an upsert never clears a person's approval.
    expect(up.payload).not.toHaveProperty('approved_at')
    expect(up.options).toEqual({ onConflict: 'fix_attempt_id,head_sha' })
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toEqual({ llm_model: 'composer-2.5' })
  })

  it('reuses a fresh verdict for the same head without reading GitHub again', async () => {
    let read = 0
    const files = async () => {
      read++
      return uiFiles()
    }
    const fresh = { verdict: 'ship', reasons: [], checks: [], ui_touched: false, model: 'grok-4.7-xhigh', agent: 'cursor', head_sha: HEAD, approved_at: null, approved_by: null, evaluated_at: new Date(NOW.getTime() - 60_000).toISOString() }
    const { db: d } = db({ existing: fresh })
    expect((await evaluateFixQuality(d, { attempt, headSha: HEAD, files, now: NOW }))!.quality.verdict).toBe('ship')
    expect(read).toBe(0)
    const stale = { ...fresh, evaluated_at: new Date(NOW.getTime() - QUALITY_RECHECK_MS - 1).toISOString(), approved_at: '2026-12-04T02:00:00Z' }
    const { db: d2 } = db({ existing: stale })
    const again = await evaluateFixQuality(d2, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(1)
    expect(again!.quality.approvedAt).toBe('2026-12-04T02:00:00Z')
  })

  it('refuses a head that is not a commit sha (it goes into a filter)', async () => {
    const { db: d } = db()
    await expect(evaluateFixQuality(d, { attempt, headSha: 'x,branch.eq.y', files: uiFiles, now: NOW })).rejects.toThrow('not a commit sha')
  })
})

describe('qualityDecision (every merge path asks it)', () => {
  it('block: a needs-you head does not merge on its own, and says why', async () => {
    const { db: d } = db()
    const q = await qualityDecision(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW, title: 'fix(card): show the plan name on the card' })
    expect(q).toMatchObject({ allowed: false, mode: 'block' })
    expect(q.reason).toContain('a person looks first')
  })

  it('warn: the same head merges, and the verdict is still stored', async () => {
    const { db: d, queries } = db({ mode: 'warn' })
    const q = await qualityDecision(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })
    expect(q).toMatchObject({ allowed: true, mode: 'warn', reason: null })
    expect(q.quality!.verdict).toBe('needs_you')
    expect(findQueries(queries, 'fix_quality_checks', 'upsert')).toHaveLength(1)
  })

  it('a generic title holds the head; the AI review hold holds it too', async () => {
    const { db: d } = db()
    const t = await qualityDecision(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW, title: 'fix: fix the reported bug' })
    expect(t.quality!.verdict).toBe('hold')
    expect(t.reason).toContain('the quality gate holds it')
    const { db: d2 } = db({ review: 'hold' })
    const r = await qualityDecision(d2, { attempt, headSha: HEAD, files: uiFiles, now: NOW, title: 'fix(card): show the plan name on the card' })
    expect(r.quality!.verdict).toBe('hold')
  })

  it("without the gate's tables every path merges as before", async () => {
    const { db: d } = db({ policyError: '42703' })
    expect(await qualityDecision(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })).toEqual({ allowed: true, mode: 'off', reason: null, quality: null })
  })
})

describe("a model's record from stored verdicts", () => {
  it('counts each fix once, and its holds', async () => {
    const { db: d } = db({ history: [{ fix_attempt_id: 'a', verdict: 'hold' }, { fix_attempt_id: 'a', verdict: 'ship' }, { fix_attempt_id: 'b', verdict: 'ship' }, { fix_attempt_id: 'c', verdict: 'hold' }] })
    expect(await modelRecordFor(d, 'p1', 'composer-2.5', NOW)).toEqual({ fixes: 3, holds: 2, reverts: 0 })
  })

  it('a model that lost trust needs a person even for a change off the screens', async () => {
    const history = ['a', 'b', 'c'].map((id) => ({ fix_attempt_id: id, verdict: 'hold' }))
    const { db: d } = db({ history })
    const files = async () => ({ files: [{ filename: 'src/lib/date.ts', patch: '@@ -1 +1 @@\n+export const x = 1' }], complete: true })
    const q = await qualityDecision(d, { attempt, headSha: HEAD, files, now: NOW, title: 'fix(date): parse ISO weeks' })
    expect(q.allowed).toBe(false)
    expect(q.reason).toContain("lost this app's trust")
  })
})

