/**
 * FILE: packages/server/src/__tests__/promise-predicted.test.ts
 * PURPOSE: N4's predicted numbers (owner's North Star UI spec, 2026-12-14, §1.5, §3.1;
 *          _shared/promise-predicted.ts): Health › Code size's newest weekly count per kind, sent
 *          beside the promises on GET /v1/admin/projects/:id/promise-health and never inside a
 *          promise's metrics, so a prediction can never count toward a state.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { predictedFromPoints, readPredicted, UNKNOWN_KNOWNS_METRIC } from '../../supabase/functions/_shared/promise-predicted.ts'

const ROOT = resolve(__dirname, '../../supabase/functions')
const NOW = Date.parse('2026-12-14T12:00:00Z')
const P = 'a0000000-0000-4000-8000-0000000000aa'

describe('predictedFromPoints', () => {
  it('the newest count per kind, each marked predicted for N4', () => {
    const out = predictedFromPoints([
      { dimension: 'emptyCatch', value: 380, ts: '2026-12-05T08:00:00Z' },
      { dimension: 'emptyCatch', value: 387, ts: '2026-12-12T08:23:48.807Z' },
      { dimension: 'todo', value: '56', ts: '2026-12-12T08:23:48.807Z' },
      { dimension: null, value: 1, ts: '2026-12-12T08:23:48.807Z' },
      { dimension: 'knownIssue', value: null, ts: '2026-12-12T08:23:48.807Z' },
    ])
    expect(out).toEqual([
      { promise: 'N4', key: 'emptyCatch', value: 387, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
      { promise: 'N4', key: 'todo', value: 56, lastComputedAt: '2026-12-12T08:23:48.807Z', state: 'predicted', source: 'predicted' },
    ])
  })
})

describe('readPredicted', () => {
  const rows = [
    { project_id: P, metric_name: UNKNOWN_KNOWNS_METRIC, dimension: 'skippedTests', value: 109, ts: '2026-12-12T08:23:48.807Z' },
    { project_id: P, metric_name: 'code_health.god_file_count', dimension: 'all', value: 4, ts: '2026-12-12T08:23:48.807Z' },
    { project_id: 'other', metric_name: UNKNOWN_KNOWNS_METRIC, dimension: 'todo', value: 9, ts: '2026-12-12T08:23:48.807Z' },
    { project_id: P, metric_name: UNKNOWN_KNOWNS_METRIC, dimension: 'todo', value: 70, ts: '2026-08-01T00:00:00Z' },
  ]

  it("reads only the app's unknown-knowns count within the look-back", async () => {
    const out = await readPredicted(makeFakeDb({ metric_series: rows }) as never, P, NOW)
    expect(out!.map((p) => [p.key, p.value])).toEqual([['skippedTests', 109]])
  })

  it('an app CI never counted gets none, and a failed read is null, never none', async () => {
    expect(await readPredicted(makeFakeDb({ metric_series: [] }) as never, P, NOW)).toEqual([])
    expect(await readPredicted(makeFakeDb({ metric_series: rows }, { failRead: () => 'boom' }) as never, P, NOW)).toBeNull()
  })
})

describe('the promise-health route', () => {
  it('sends predictions beside the promises, never into a promise state', () => {
    const route = readFileSync(resolve(ROOT, 'api/routes/promise-health.ts'), 'utf8')
    expect(route).toMatch(/readPredicted\(db, projectId/)
    expect(route).toMatch(/everyone: everyone\.promises, predicted, readInCode: inCode, trends, canSetTargets: /)
    // buildPromiseHealth (the states) never sees them.
    expect(route).not.toMatch(/buildPromiseHealth\([^)]*predicted/)
  })
})
