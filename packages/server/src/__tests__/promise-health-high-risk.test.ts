/**
 * FILE: packages/server/src/__tests__/promise-health-high-risk.test.ts
 * PURPOSE: N6 "High-risk fixes merged with nobody reading the diff" (ADR 0132) after review r3.
 *          On 2026-12-10 no fix shipped in 30 days carried an expectation contract, so the count found
 *          no high-risk fix and read a measured 0 (a false OK). The risk now comes from the stored
 *          contract, else from the fix's own file list by the check's rule (fixRisk); a shipped fix
 *          nobody read with neither makes the count Not checked, never 0. Also the fill that gives
 *          every fix with a PR its contract (expectation-fill.ts), never replacing the check's.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const P = '2000000d-0000-4000-8000-000000000000'
const day = 86_400_000
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString()

let health: typeof import('../../supabase/functions/_shared/promise-health.ts')
let healthDb: typeof import('../../supabase/functions/_shared/promise-health-db.ts')
let fill: typeof import('../../supabase/functions/_shared/expectation-fill.ts')
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  health = await import('../../supabase/functions/_shared/promise-health.ts')
  healthDb = await import('../../supabase/functions/_shared/promise-health-db.ts')
  fill = await import('../../supabase/functions/_shared/expectation-fill.ts')
})

const decision = (fixId: string) => ({ id: `d-${fixId}`, project_id: P, fix_attempt_id: fixId, decision: 'folded', decided_by_kind: 'fold_agent', decided_at: at(2) })
const fix = (id: string, over: Record<string, unknown>) => ({ id, project_id: P, expectation: null, files_changed: null, ...over })
/** A person's review comment before the decision: a read (diff-read-gate.ts isReadRow). */
const read = (fixId: string) => ({ id: `a-${fixId}`, project_id: P, fix_attempt_id: fixId, source: 'github_review_comment', actor_kind: 'person', dwell_bucket: null, state: null, at: at(3) })

async function highRiskMetric(seed: Record<string, unknown[]>) {
  const inputs = await healthDb.loadPromiseHealthInputs(makeFakeDb(seed as never) as never, P)
  const h = health.buildPromiseHealth(inputs, new Date())
  return { inputs, metric: h.promises.flatMap((p) => p.metrics).find((m) => m.id === 'high_risk_unread')! }
}

describe('promise health: high-risk fixes merged unread (N6)', () => {
  it('expectation present: its risk counts', async () => {
    const { inputs, metric } = await highRiskMetric({
      fix_decisions: [decision('f-high'), decision('f-low')],
      fix_attempts: [fix('f-high', { risk: 'high' }), fix('f-low', { risk: 'low' })],
    })
    expect(inputs.highRisk).toEqual({ shipped: 1, unread: 1, unclassified: 0 })
    expect(metric).toMatchObject({ value: 1, of: 1, state: 'needs_you' })
  })

  it('expectation missing: the file list decides, by the check\'s own rule', async () => {
    const { inputs, metric } = await highRiskMetric({
      fix_decisions: [decision('f-mig'), decision('f-code'), decision('f-auth')],
      fix_attempts: [
        fix('f-mig', { files_changed: ['supabase/migrations/20261210_x.sql'] }),
        fix('f-code', { files_changed: ['src/lib/math.ts'] }),
        fix('f-auth', { files_changed: ['src/auth/session.ts'] }),
      ],
      fix_attention_events: [read('f-auth')],
    })
    // Two high-risk fixes; the sign-in one was read first, the migration was not.
    expect(inputs.highRisk).toEqual({ shipped: 2, unread: 1, unclassified: 0 })
    expect(metric).toMatchObject({ value: 1, of: 2, state: 'needs_you' })
  })

  it('both missing: an unread fix of unknown risk makes it Not checked, never a measured 0; [] counts as missing', async () => {
    const { inputs, metric } = await highRiskMetric({
      fix_decisions: [decision('f-none'), decision('f-empty'), decision('f-code')],
      fix_attempts: [fix('f-none', {}), fix('f-empty', { files_changed: [] }), fix('f-code', { files_changed: ['src/lib/math.ts'] })],
    })
    expect(inputs.highRisk).toEqual({ shipped: 0, unread: 0, unclassified: 2 })
    expect(metric).toMatchObject({ value: 0, state: 'not_checked', detail: { unclassified: 2 } })
  })

  // Console walk r8 (2026-12-11, #2): 71 of 78 shipped fixes went out in a batch PR with no
  // fix_decisions row, so this read "1 of 1" beside Shipped past a hold's 16 high risk.
  it('counts a fix shipped in a batch with no decision row, unread, at its ship time', async () => {
    const { inputs, metric } = await highRiskMetric({
      fix_decisions: [decision('f-decided')],
      fix_attempts: [
        fix('f-decided', { files_changed: ['supabase/migrations/20261210_y.sql'], shipped_at: at(2) }),
        fix('f-batch', { files_changed: ['supabase/migrations/20261210_x.sql'], shipped_at: at(1), merged_via_pr_number: 9 }),
        fix('f-batch-low', { files_changed: ['src/lib/math.ts'], shipped_at: at(1), merged_via_pr_number: 9 }),
        fix('f-old', { files_changed: ['supabase/migrations/20261001_z.sql'], shipped_at: at(45) }),
      ],
    })
    expect(inputs.highRisk).toEqual({ shipped: 2, unread: 2, unclassified: 0 })
    expect(metric).toMatchObject({ value: 2, of: 2, state: 'needs_you' })
  })

  it('an unknown-risk fix a person read changes nothing: the 0 is measured', async () => {
    const { inputs, metric } = await highRiskMetric({
      fix_decisions: [decision('f-none'), decision('f-code')],
      fix_attempts: [fix('f-none', {}), fix('f-code', { files_changed: ['src/lib/math.ts'] })],
      fix_attention_events: [read('f-none')],
    })
    expect(inputs.highRisk).toEqual({ shipped: 0, unread: 0, unclassified: 0 })
    expect(metric).toMatchObject({ value: 0, state: 'ok' })
  })

  it('a real miss beside an unknown one is Needs you', async () => {
    const { metric } = await highRiskMetric({
      fix_decisions: [decision('f-mig'), decision('f-none')],
      fix_attempts: [fix('f-mig', { files_changed: ['db/migrations/1.sql'] }), fix('f-none', {})],
    })
    expect(metric).toMatchObject({ value: 1, state: 'needs_you', detail: { unclassified: 1 } })
  })
})

describe('expectation fill (ci-sync phase 7)', () => {
  const NOW = new Date()
  const attempt = (id: string, over: Record<string, unknown>) => ({
    id, project_id: P, pr_url: `https://github.com/o/r/pull/${id.length}`, created_at: at(2), expectation: null, files_changed: ['src/lib/math.ts'], lines_changed: 12, ...over,
  })

  it('fills a missing contract from the file list, never replaces one, and skips fixes with no files, no PR or too old', async () => {
    const checked = { version: 1, risk: 'low', changeType: 'logic' }
    const db = makeFakeDb({
      fix_attempts: [
        attempt('a-fill', {}),
        attempt('a-mig', { files_changed: ['supabase/migrations/x.sql'], lines_changed: 5 }),
        attempt('a-checked', { expectation: checked }),
        attempt('a-nofiles', { files_changed: null }),
        attempt('a-nopr', { pr_url: null }),
        attempt('a-old', { created_at: at(45) }),
      ],
    } as never)
    const r = await fill.fillMissingExpectations(db as never, { now: NOW })
    expect(r).toMatchObject({ filled: 2, failed: 0 })
    const rows = (await (db as never as { from: (t: string) => { select: (c: string) => Promise<{ data: Array<{ id: string; expectation: Record<string, unknown> | null }> }> } }).from('fix_attempts').select('*')).data
    const byId = new Map(rows.map((x) => [x.id, x.expectation]))
    expect(byId.get('a-fill')).toMatchObject({ version: 1, from: 'file_list', risk: 'medium', lines: 12 })
    expect(byId.get('a-mig')).toMatchObject({ from: 'file_list', risk: 'high', changeType: 'migration' })
    expect(byId.get('a-checked')).toEqual(checked)
    expect(byId.get('a-nofiles')).toBeNull()
    expect(byId.get('a-nopr')).toBeNull()
    expect(byId.get('a-old')).toBeNull()
  })

  it('an empty file list gets no contract', async () => {
    const db = makeFakeDb({ fix_attempts: [attempt('a-empty', { files_changed: [] })] } as never)
    const r = await fill.fillMissingExpectations(db as never, { now: NOW })
    expect(r.filled).toBe(0)
  })
})
