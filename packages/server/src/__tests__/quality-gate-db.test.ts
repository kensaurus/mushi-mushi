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

/** A branch capture run as the database holds it (ADR 0112). */
interface Capture { id: string; project: string; kind: string; fix: string; head: string; finished: string }

/** Answer a ux_runs read the way Postgres would: every eq filter and the finished_at bound must hold. */
function capturesMatching(q: FakeQuery, rows: Capture[]): Array<{ id: string }> {
  const col: Record<string, (c: Capture) => string> = {
    project_id: (c) => c.project,
    kind: () => 'scorecard',
    'current_progress->>kind': (c) => c.kind,
    'current_progress->>fix_attempt_id': (c) => c.fix,
    'current_progress->>head_sha': (c) => c.head,
  }
  return rows
    .filter((c) => q.filters.every((f) => {
      const [k, v] = f.args as [string, string]
      if (f.method === 'eq') return col[k] ? col[k](c) === v : false
      if (f.method === 'gt' && k === 'finished_at') return Date.parse(c.finished) > Date.parse(v)
      return true
    }))
    .map((c) => ({ id: c.id }))
}

function db(opts: { policyError?: string; prCheckColumnsMissing?: boolean; existing?: Record<string, unknown> | null; mode?: string; history?: Array<{ fix_attempt_id: string; verdict: string }>; review?: string; captures?: Capture[]; serve?: string | null } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'project_settings') {
      if (opts.policyError) return { data: null, error: { code: opts.policyError, message: 'column does not exist' } }
      // ADR 0116's columns before their migration.
      if (opts.prCheckColumnsMissing && String(q.columns ?? '').includes('pr_check_mode')) return { data: null, error: { code: '42703', message: 'column project_settings.pr_check_mode does not exist' } }
      return { data: { quality_gate_mode: opts.mode ?? 'block', quality_ui_models: ['grok-4.7-*'], quality_score_drop: 1, quality_require_screens: false, quality_banned_patterns: [], screens_serve_command: opts.serve ?? null } }
    }
    // The model's record: a select by model (no head filter).
    if (q.table === 'fix_quality_checks' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'model')) return { data: opts.history ?? [] }
    if (q.table === 'fix_quality_checks' && q.op === 'select') return { data: opts.existing ?? null }
    if (q.table === 'fix_reviews') return { data: opts.review ? [{ verdict: opts.review, completed_at: '2026-12-04T02:00:00Z' }] : [] }
    if (q.table === 'fix_quality_checks' && q.op === 'upsert') return { data: { ...(q.payload as Record<string, unknown>), approved_at: opts.existing?.approved_at ?? null, approved_by: null } }
    if (q.table === 'work_claims') return { data: [{ model: 'composer-2.5', agent: 'cursor', lane_id: 'l1' }] }
    if (q.table === 'work_lanes') return { data: { name: 'solo-boss' } }
    // ADR 0112: a branch capture of this head that ended after the stored verdict.
    if (q.table === 'ux_runs' && q.filters.some((f) => f.method === 'gt' && f.args[0] === 'finished_at')) return { data: capturesMatching(q, opts.captures ?? []) }
    if (q.table === 'ux_runs') return { data: [] }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: { pr_url: 'https://github.com/acme/app/pull/7', branch: 'mushi/fix-1' } }
    return { data: null }
  })
}

/** A branch capture of this fix's head that ended 30 s ago, after a verdict stored 60 s ago. */
function capture(o: Partial<Capture> = {}): Capture {
  return { id: 'run-1', project: 'p1', kind: 'branch_capture', fix: 'f1', head: HEAD, finished: new Date(NOW.getTime() - 30_000).toISOString(), ...o }
}

describe('evaluateFixQuality', () => {
  it('is off (null) until the policy columns exist, so Decide for me behaves as before', async () => {
    const { db: d } = db({ policyError: '42703' })
    expect(await evaluateFixQuality(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })).toBeNull()
  })

  it("stays on when only Mushi check's newer columns are missing (a function deployed before their migration)", async () => {
    const { db: d } = db({ prCheckColumnsMissing: true })
    const out = await evaluateFixQuality(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })
    expect(out).not.toBeNull()
    // Columns not there yet = an app from before ADR 0116: no floor (upgrade rule 2026-12-05; was 6).
    expect(out!.policy).toMatchObject({ mode: 'block', prCheckMode: 'off', screensFloor: 0 })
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

  // 2026-12-16: "Decide for me" and the verified merge did not pass the model, so every cloud fix they
  // judged read as "does not know which model wrote this" and went to a person.
  it("reads the fix's model itself when the caller left it out; one that is really empty still takes the claim's", async () => {
    const { llm_model: _left, ...noModel } = attempt
    const run = async (stored: string | null, input: typeof noModel & { llm_model?: string | null }) => {
      const { db: d } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'project_settings') return { data: { quality_gate_mode: 'block', quality_ui_models: ['claude-opus-*'], quality_score_drop: 1, quality_require_screens: false, quality_banned_patterns: [] } }
        if (q.table === 'fix_quality_checks' && q.op === 'upsert') return { data: q.payload as Record<string, unknown> }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: { llm_model: stored } }
        if (q.table === 'work_claims') return { data: stored ? [] : [{ model: 'composer-2.5', agent: 'cursor', lane_id: null }] }
        return { data: null }
      })
      const out = await evaluateFixQuality(d, { attempt: input, headSha: HEAD, files: uiFiles, now: NOW })
      return { model: out!.quality.model, check: out!.quality.checks.find((c) => c.id === 'model')!.status }
    }
    expect(await run('claude-opus-5-5?effort=medium', noModel)).toEqual({ model: 'claude-opus-5-5?effort=medium', check: 'pass' })
    // A known model the app does not trust still goes to a person.
    expect(await run('claude-sonnet-5-5', noModel)).toEqual({ model: 'claude-sonnet-5-5', check: 'needs_person' })
    expect(await run(null, noModel)).toMatchObject({ model: 'composer-2.5' })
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

  // ADR 0112: a capture that ended after the stored verdict is read now, not 30 minutes later.
  it('checks again at once when a branch capture of this head ended after the stored verdict', async () => {
    let read = 0
    const files = async () => {
      read++
      return uiFiles()
    }
    const fresh = { verdict: 'needs_you', reasons: [], checks: [], ui_touched: true, model: 'composer-2.5', agent: 'cursor', head_sha: HEAD, approved_at: null, approved_by: null, evaluated_at: new Date(NOW.getTime() - 60_000).toISOString() }
    await evaluateFixQuality(db({ existing: fresh }).db, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(0)
    await evaluateFixQuality(db({ existing: fresh, captures: [capture()] }).db, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(1)
  })

  // ADR 0122: a fresh verdict that waits for a side-by-side look is asked again, so the look counts once it lands.
  it('checks again at once while the stored verdict waits for a side-by-side look', async () => {
    let read = 0
    const files = async () => {
      read++
      return uiFiles()
    }
    const screens = (needsPairwise: string[]) => [{ id: 'screens', status: 'needs_person', label: 'Screens', detail: '', evidence: { compared: 0, needsPairwise } }]
    const fresh = { verdict: 'needs_you', reasons: [], ui_touched: true, model: 'composer-2.5', agent: 'cursor', head_sha: HEAD, approved_at: null, approved_by: null, evaluated_at: new Date(NOW.getTime() - 60_000).toISOString() }
    await evaluateFixQuality(db({ existing: { ...fresh, checks: screens([]) } }).db, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(0)
    await evaluateFixQuality(db({ existing: { ...fresh, checks: screens(['/settings']) } }).db, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(1)
  })

  it('a capture of another head, another fix, another app, or one that ended before the verdict does not re-check', async () => {
    let read = 0
    const files = async () => {
      read++
      return uiFiles()
    }
    const fresh = { verdict: 'needs_you', reasons: [], checks: [], ui_touched: true, model: 'composer-2.5', agent: 'cursor', head_sha: HEAD, approved_at: null, approved_by: null, evaluated_at: new Date(NOW.getTime() - 60_000).toISOString() }
    const before = new Date(NOW.getTime() - 120_000).toISOString()
    const others = [capture({ head: 'fedcba0987654321' }), capture({ fix: 'f2' }), capture({ project: 'p2' }), capture({ kind: 'site' }), capture({ finished: before })]
    for (const c of others) await evaluateFixQuality(db({ existing: fresh, captures: [c] }).db, { attempt, headSha: HEAD, files, now: NOW })
    expect(read).toBe(0)
  })

  it('a screen change with no capture says what to set so it can be scored', async () => {
    const { db: d } = db()
    const out = await evaluateFixQuality(d, { attempt, headSha: HEAD, files: uiFiles, now: NOW })
    const screens = out!.quality.checks.find((c) => c.id === 'screens')!
    expect(screens.detail).toContain('Set how your app is served locally (Settings, Quality gate)')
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

  it("counts a regression against the model only where its own diff shipped (own merge or as-is)", async () => {
    const { db: d, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_quality_checks') return { data: [] }
      if (q.table === 'fix_regressions') return { data: [{ fix_attempt_id: 'own' }, { fix_attempt_id: 'as-is' }, { fix_attempt_id: 'content-only' }] }
      if (q.table === 'fix_attempts') {
        const ownDiffOnly = q.filters.some((f) => f.method === 'or' && f.args[0] === 'merged_at.not.is.null,shipped_as_is.eq.true')
        return { data: (ownDiffOnly ? ['own', 'as-is'] : ['own', 'as-is', 'content-only']).map((id) => ({ id })) }
      }
      return { data: null }
    })
    expect(await modelRecordFor(d, 'p1', 'composer-2.5', NOW)).toEqual({ fixes: 2, holds: 0, reverts: 2 })
    expect(findQueries(queries, 'fix_attempts', 'select')[0]!.filters).toContainEqual({ method: 'eq', args: ['llm_model', 'composer-2.5'] })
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

