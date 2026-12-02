/**
 * G-02: the retention sweep and project deletion delete a report's stored
 * screenshot before its row, and keep the row when the object delete fails.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ listPlans: async () => [] }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageAdapter: async () => ({ delete: async () => {} }),
  getStorageSettings: async () => null,
}))

import { deleteOldReportsBatch } from '../../supabase/functions/retention-sweep/index.ts'
import { deleteProjectScreenshots } from '../../supabase/functions/_shared/report-objects.ts'

class Chain {
  calls: string[] = []
  constructor(private readonly result: { data: unknown; error: { message: string } | null }) {}
  select(c?: string) { this.calls.push(`select:${c ?? ''}`); return this }
  or(f: string) { this.calls.push(`or:${f}`); return this }
  eq() { return this }
  lt() { return this }
  gt() { return this }
  neq(c: string, v: unknown) { this.calls.push(`neq:${c}=${String(v)}`); return this }
  not(c: string, op: string, v: unknown) { this.calls.push(`not:${c}.${op}.${String(v)}`); return this }
  order() { return this }
  limit() { return this }
  delete() { this.calls.push('delete'); return this }
  in(_c: string, v: unknown[]) { this.calls.push(`in:${(v as string[]).join(',')}`); return this }
  async returns() { return this.result }
  then(res: (v: unknown) => unknown) { return Promise.resolve(this.result).then(res) }
}

function db(chains: Chain[], storage?: { remove: (keys: string[]) => Promise<{ error: { message: string } | null }> }) {
  return {
    from: vi.fn(() => {
      const next = chains.shift()
      if (!next) throw new Error('unexpected query')
      return next
    }),
    storage: { from: vi.fn(() => storage ?? { remove: async () => ({ error: null }) }) },
  }
}

const SHOT = (k: string) => `storage://supabase/screenshots/p1/${k}.png`
const REPLAY = (k: string) => `storage://supabase/screenshots/p1/replays/${k}.json`

describe('deleteOldReportsBatch deletes screenshots first', () => {
  it('deletes each screenshot, then the rows', async () => {
    const select = new Chain({ data: [{ id: 'r1', screenshot_path: SHOT('a') }, { id: 'r2', screenshot_path: null }], error: null })
    const del = new Chain({ data: [{ id: 'r1' }, { id: 'r2' }], error: null })
    const deleteObject = vi.fn(async () => {})
    const out = await deleteOldReportsBatch(db([select, del]) as never, 'p1', '2026-01-01', 2, null, { deleteObject })
    expect(deleteObject).toHaveBeenCalledWith(expect.anything(), 'p1', SHOT('a'))
    expect(deleteObject).toHaveBeenCalledTimes(1)
    expect(del.calls).toContain('in:r1,r2')
    expect(out).toMatchObject({ deleted: 2, error: null, screenshotsDeleted: 1, keptIds: [], selected: 2 })
  })

  it('keeps a row whose screenshot could not be deleted, so the next run retries it', async () => {
    const select = new Chain({ data: [{ id: 'r1', screenshot_path: SHOT('a') }, { id: 'r2', screenshot_path: SHOT('b') }], error: null })
    const del = new Chain({ data: [{ id: 'r2' }], error: null })
    const deleteObject = vi.fn(async (_db: unknown, _p: string, path: string) => {
      if (path === SHOT('a')) throw new Error('storage down')
    })
    const out = await deleteOldReportsBatch(db([select, del]) as never, 'p1', '2026-01-01', 2, null, { deleteObject })
    expect(del.calls).toContain('in:r2')
    expect(del.calls).not.toContain('in:r1,r2')
    expect(out).toMatchObject({ deleted: 1, keptIds: ['r1'], screenshotsDeleted: 1 })
  })

  it('issues no row delete when every screenshot failed', async () => {
    const select = new Chain({ data: [{ id: 'r1', screenshot_path: SHOT('a') }], error: null })
    const database = db([select])
    const out = await deleteOldReportsBatch(database as never, 'p1', '2026-01-01', 2, null, {
      deleteObject: async () => { throw new Error('no') },
    })
    expect(database.from).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ deleted: 0, keptIds: ['r1'] })
  })

  it('deletes the session replay too, and keeps the row when the replay delete fails', async () => {
    const select = new Chain({
      data: [
        { id: 'r1', screenshot_path: SHOT('a'), replay_path: REPLAY('a') },
        { id: 'r2', screenshot_path: null, replay_path: REPLAY('b') },
      ],
      error: null,
    })
    const del = new Chain({ data: [{ id: 'r1' }], error: null })
    const deleteObject = vi.fn(async (_db: unknown, _p: string, path: string) => {
      if (path === REPLAY('b')) throw new Error('storage down')
    })
    const out = await deleteOldReportsBatch(db([select, del]) as never, 'p1', '2026-01-01', 2, null, { deleteObject })
    expect(select.calls[0]).toContain('custom_metadata->>replayPath')
    expect(deleteObject.mock.calls.map((c) => c[2])).toEqual([SHOT('a'), REPLAY('a'), REPLAY('b')])
    expect(del.calls).toContain('in:r1')
    expect(out).toMatchObject({ deleted: 1, keptIds: ['r2'], screenshotsDeleted: 2 })
  })

  it('skips rows kept earlier in the run', async () => {
    const select = new Chain({ data: [], error: null })
    await deleteOldReportsBatch(db([select]) as never, 'p1', '2026-01-01', 2, 'first', { skipIds: ['r1', 'r9'] })
    expect(select.calls).toContain('neq:id=first')
    expect(select.calls).toContain('not:id.in.(r1,r9)')
  })
})

describe('deleteProjectScreenshots (project deletion)', () => {
  it('removes Supabase objects in batches and BYO objects through the adapter', async () => {
    const page = new Chain({
      data: [
        { id: 'a', screenshot_path: SHOT('a') },
        { id: 'b', screenshot_path: SHOT('b') },
        { id: 'c', screenshot_path: 'storage://s3/byo-bucket/c.png' },
      ],
      error: null,
    })
    const remove = vi.fn(async () => ({ error: null }))
    const deleteObject = vi.fn(async () => {})
    const out = await deleteProjectScreenshots(db([page], { remove }) as never, 'p1', deleteObject)
    expect(remove).toHaveBeenCalledWith(['p1/a.png', 'p1/b.png'])
    expect(deleteObject).toHaveBeenCalledWith(expect.anything(), 'p1', 'storage://s3/byo-bucket/c.png')
    expect(out).toEqual({ deleted: 3, failed: 0 })
  })

  it('removes session replays with the screenshots, including reports that only have a replay', async () => {
    const page = new Chain({
      data: [
        { id: 'a', screenshot_path: SHOT('a'), replay_path: REPLAY('a') },
        { id: 'b', screenshot_path: null, replay_path: REPLAY('b') },
      ],
      error: null,
    })
    const remove = vi.fn(async () => ({ error: null }))
    const out = await deleteProjectScreenshots(db([page], { remove }) as never, 'p1')
    expect(page.calls).toContain('or:screenshot_path.not.is.null,custom_metadata->>replayPath.not.is.null')
    expect(remove).toHaveBeenCalledWith(['p1/a.png', 'p1/replays/a.json', 'p1/replays/b.json'])
    expect(out).toEqual({ deleted: 3, failed: 0 })
  })

  it('counts failures so the caller stops the project delete', async () => {
    const page = new Chain({ data: [{ id: 'a', screenshot_path: SHOT('a') }], error: null })
    const out = await deleteProjectScreenshots(db([page], { remove: async () => ({ error: { message: 'down' } }) }) as never, 'p1')
    expect(out).toEqual({ deleted: 0, failed: 1 })
  })
})
