/**
 * QA run evidence ages out with each app's own retention window (retention-sweep
 * deleteOldQaEvidence): files first, only that app's rows, only rows past the cutoff, a missing
 * bucket holds no files, and a failed file delete keeps the rows for the next run.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ listPlans: async () => [] }))

import { deleteOldQaEvidence, QA_EVIDENCE_BUCKET } from '../../supabase/functions/retention-sweep/index.ts'

const P = 'p-mine'
const CUTOFF = '2026-11-01T00:00:00.000Z'

interface Ev { id: string; run_id: string; storage_path: string | null; captured_at: string }
let runs: Array<{ id: string; project_id: string }>
let evidence: Ev[]
let removed: string[][]
let removeError: string | null

function fakeDb() {
  return {
    from(table: string) {
      if (table !== 'qa_story_evidence') throw new Error(`unexpected table ${table}`)
      const f: { project?: string; before?: string; limit?: number; ids?: string[] } = {}
      const chain = {
        select: () => chain,
        eq: (col: string, v: string) => {
          if (col === 'qa_story_runs.project_id') f.project = v
          return chain
        },
        lt: (_c: string, v: string) => ((f.before = v), chain),
        order: () => chain,
        limit: async (n: number) => {
          const mine = new Set(runs.filter((r) => r.project_id === f.project).map((r) => r.id))
          const data = evidence
            .filter((e) => mine.has(e.run_id) && e.captured_at < f.before!)
            .sort((a, b) => a.captured_at.localeCompare(b.captured_at))
            .slice(0, n)
          return { data, error: null }
        },
        delete: () => ({
          in: async (_c: string, ids: string[]) => {
            evidence = evidence.filter((e) => !ids.includes(e.id))
            return { error: null }
          },
        }),
      }
      return chain
    },
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          expect(bucket).toBe(QA_EVIDENCE_BUCKET)
          if (removeError) return { data: null, error: { message: removeError } }
          removed.push(paths)
          return { data: [], error: null }
        },
      }),
    },
  } as never
}

beforeEach(() => {
  runs = [{ id: 'r1', project_id: P }, { id: 'r2', project_id: 'p-other' }]
  evidence = [
    { id: 'old1', run_id: 'r1', storage_path: `qa-evidence/${P}/r1/step-1.png`, captured_at: '2026-06-11T09:00:00Z' },
    { id: 'old2', run_id: 'r1', storage_path: `qa-evidence/${P}/r1/console.json`, captured_at: '2026-10-01T09:00:00Z' },
    { id: 'new', run_id: 'r1', storage_path: `qa-evidence/${P}/r1/step-2.png`, captured_at: '2026-12-01T09:00:00Z' },
    { id: 'others', run_id: 'r2', storage_path: 'qa-evidence/p-other/r2/step-1.png', captured_at: '2026-06-11T09:00:00Z' },
  ]
  removed = []
  removeError = null
})

describe('deleteOldQaEvidence', () => {
  it("deletes this app's evidence past the cutoff, files first, and keeps the rest", async () => {
    expect(await deleteOldQaEvidence(fakeDb(), P, CUTOFF)).toEqual({ deleted: 2, error: null })
    expect(removed).toEqual([[`${P}/r1/step-1.png`, `${P}/r1/console.json`]])
    expect(evidence.map((e) => e.id)).toEqual(['new', 'others'])
  })

  it('a missing bucket holds no files, so the rows go', async () => {
    removeError = 'Bucket not found'
    expect(await deleteOldQaEvidence(fakeDb(), P, CUTOFF)).toEqual({ deleted: 2, error: null })
    expect(evidence.map((e) => e.id)).toEqual(['new', 'others'])
  })

  it('keeps the rows when a file cannot be deleted, so the next run finds it again', async () => {
    removeError = 'storage down'
    expect(await deleteOldQaEvidence(fakeDb(), P, CUTOFF)).toEqual({ deleted: 0, error: 'storage down' })
    expect(evidence).toHaveLength(4)
  })

  it('works through the backlog in batches', async () => {
    evidence = Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, run_id: 'r1', storage_path: null, captured_at: `2026-07-0${i + 1}T00:00:00Z` }))
    expect(await deleteOldQaEvidence(fakeDb(), P, CUTOFF, 2)).toEqual({ deleted: 5, error: null })
    expect(evidence).toEqual([])
    expect(removed).toEqual([])
  })
})
