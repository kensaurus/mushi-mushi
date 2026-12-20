/**
 * FILE: packages/server/src/__tests__/relabel-note.test.ts
 * PURPOSE: The console's "this is a correction" line reads when the relabelling ran on this app and how
 *          many reports it moved, from the script's own saved old values (relabel-note.ts, ADR 0143).
 */
import { describe, expect, it } from 'vitest'
import { RELABEL_BATCH, relabelNote } from '../../supabase/functions/_shared/relabel-note.ts'
import { BATCH } from '../../../../scripts/backfill-agent-report-provenance.mjs'

const P = '10000000-0000-4000-8000-000000000001'
const stub = (answer: { data: unknown; error: unknown; count: number | null }) => {
  const asked: Array<[string, ...unknown[]]> = []
  const q: Record<string, (...a: unknown[]) => unknown> = {}
  for (const m of ['select', 'eq', 'order']) q[m] = (...a: unknown[]) => (asked.push([m, ...a]), q)
  q.limit = (...a: unknown[]) => (asked.push(['limit', ...a]), Promise.resolve(answer))
  return { db: { from: (t: string) => (asked.push(['from', t]), q) } as never, asked }
}

describe('relabelNote', () => {
  it("reads this app's rows of the script's batch: the first save and how many", async () => {
    const { db, asked } = stub({ data: [{ saved_at: '2026-12-18T04:00:00Z' }], error: null, count: 17 })
    expect(await relabelNote(db, P)).toEqual({ at: '2026-12-18T04:00:00Z', moved: 17 })
    expect(asked).toContainEqual(['from', 'report_provenance_backup'])
    expect(asked).toContainEqual(['eq', 'batch', RELABEL_BATCH])
    expect(asked).toContainEqual(['eq', 'reports.project_id', P])
  })

  it('is null when it has not run here, moved none, or could not be read', async () => {
    expect(await relabelNote(stub({ data: [], error: null, count: 0 }).db, P)).toBeNull()
    expect(await relabelNote(stub({ data: null, error: { message: 'relation does not exist' }, count: null }).db, P)).toBeNull()
  })

  it("names the script's batch, so the line goes with its undo", () => {
    expect(RELABEL_BATCH).toBe(BATCH)
  })
})
