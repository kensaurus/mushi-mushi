/**
 * The file path on a report row decides nothing by itself: signing and every
 * delete run with the service role, so each checks that the file sits in the
 * report's own app first. A path that is not the app's is left alone, and never
 * stops the delete of the report.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ settings: null as Record<string, unknown> | null, settingsFail: false, adapterDeleted: [] as string[] }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ listPlans: async () => [] }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageSettings: async (_p: string, opts?: { strict?: boolean }) => {
    if (state.settingsFail && opts?.strict) throw new Error('storage settings read failed: down')
    return state.settingsFail ? null : state.settings
  },
  getStorageAdapter: async () => ({
    delete: async (key: string) => void state.adapterDeleted.push(key),
    signedUrl: async (key: string) => `https://byo.example/${key}?sig=1`,
  }),
}))

import { deleteProjectScreenshots, deleteStoredObject, readStoredImage, signScreenshotLinks, signStoredObject } from '../../supabase/functions/_shared/report-objects.ts'
import { deleteOldReportsBatch } from '../../supabase/functions/retention-sweep/index.ts'

const MINE = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const own = `storage://supabase/screenshots/${MINE}/replays/a1.json`
const ownShot = `storage://supabase/screenshots/${MINE}/a1.png`
const FOREIGN = [
  `storage://supabase/screenshots/${OTHER}/replays/a1.json`,
  `storage://supabase/screenshots/${OTHER}/${MINE}/a1.json`,
  `storage://supabase/screenshots/${MINE}/%2e%2e/${OTHER}/a1.png`,
  `storage://supabase/screenshots/${MINE}/../${OTHER}/a1.png`,
  `storage://supabase/screenshots/${MINE}/deep/er/a1.png`,
  `storage://supabase/voice-intake/${MINE}/a1.webm`,
  `storage://supabase/release-kits/${MINE}/a1.png`,
  `storage://s3/their-bucket/${OTHER}/a1.png`,
  `${OTHER}/replays/a1.json`,
  'https://evil.example/a1.png',
]

function database(rows: unknown[] = []) {
  const removed: string[] = []
  const signed: string[] = []
  const deletedRows: string[][] = []
  const pages = [rows, []]
  // deno-lint-ignore no-explicit-any
  const query = (): any => {
    let deleting = false
    // deno-lint-ignore no-explicit-any
    const q: any = {}
    for (const m of ['select', 'eq', 'or', 'gt', 'lt', 'neq', 'not', 'order', 'limit']) q[m] = () => q
    q.delete = () => ((deleting = true), q)
    q.in = (_c: string, ids: string[]) => (deleting && deletedRows.push(ids), q)
    const result = () => ({ data: deleting ? (deletedRows.at(-1) ?? []).map((id) => ({ id })) : pages.shift() ?? [], error: null })
    q.returns = async () => result()
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok)
    return q
  }
  const db = {
    from: query,
    storage: {
      from: (bucket: string) => ({
        remove: async (keys: string[]) => (removed.push(...keys.map((k) => `${bucket}/${k}`)), { data: keys, error: null }),
        createSignedUrl: async (key: string) => (signed.push(key), { data: { signedUrl: `https://x.test/object/sign/${key}` }, error: null }),
        download: async (key: string) => (signed.push(key), { data: new Blob([new Uint8Array([1])]), error: null }),
      }),
    },
  }
  return { db: db as never, removed, signed, deletedRows }
}

beforeEach(() => {
  state.settings = null
  state.settingsFail = false
  state.adapterDeleted = []
})

describe('reading', () => {
  it.each(FOREIGN)('never signs or reads %s', async (path) => {
    const { db, signed } = database()
    expect(await signStoredObject(db, MINE, path, 600)).toBeNull()
    expect(await readStoredImage(db, MINE, path)).toBeNull()
    expect((await signScreenshotLinks(db, MINE, [{ report_id: 'r', path }]))[0].url).toBeNull()
    expect(signed).toEqual([])
  })

  it('signs the app\'s own files', async () => {
    const { db, signed } = database()
    expect(await signStoredObject(db, MINE, own, 600)).toContain('/object/sign/')
    expect((await signScreenshotLinks(db, MINE, [{ report_id: 'r', path: ownShot }]))[0].url).toContain('/object/sign/')
    expect(signed).toHaveLength(2)
  })

  it('in the app\'s own Supabase bucket, and in its S3 bucket behind a prefix', async () => {
    state.settings = { provider: 'supabase', bucket: 'acme-shots' }
    expect(await signStoredObject(database().db, MINE, `storage://supabase/acme-shots/${MINE}/a1.png`)).toContain('/object/sign/')
    state.settings = { provider: 's3', bucket: 'byo', path_prefix: 'bugs/prod' }
    expect(await signStoredObject(database().db, MINE, `storage://s3/byo/bugs/prod/${MINE}/a1.png`)).toContain('byo.example')
    // Uploads fall back to the default bucket while the app's own storage cannot be reached.
    expect(await signStoredObject(database().db, MINE, ownShot)).toContain('/object/sign/')
  })
})

describe('deleting', () => {
  it.each(FOREIGN)('leaves %s alone, and says so', async (path) => {
    const { db, removed } = database()
    expect(await deleteStoredObject(db, MINE, path)).toBe(false)
    expect(removed).toEqual([])
    expect(state.adapterDeleted).toEqual([])
  })

  it('deletes the app\'s own files', async () => {
    const { db, removed } = database()
    expect(await deleteStoredObject(db, MINE, own)).toBe(true)
    expect(removed).toEqual([`screenshots/${MINE}/replays/a1.json`])
    state.settings = { provider: 's3', bucket: 'byo' }
    expect(await deleteStoredObject(db, MINE, `storage://s3/byo/${MINE}/a1.png`)).toBe(true)
    expect(state.adapterDeleted).toEqual([`${MINE}/a1.png`])
  })

  it('a failed settings read stops the delete instead of passing for "not ours"', async () => {
    state.settingsFail = true
    await expect(deleteStoredObject(database().db, MINE, `storage://supabase/acme-shots/${MINE}/a1.png`)).rejects.toThrow(/settings read failed/)
  })

  it('the retention sweep deletes the report and its own file, never another app\'s', async () => {
    const { db, removed, deletedRows } = database([{ id: 'r1', screenshot_path: ownShot, replay_path: FOREIGN[0] }])
    const out = await deleteOldReportsBatch(db, MINE, '2026-01-01', 1)
    expect(removed).toEqual([`screenshots/${MINE}/a1.png`])
    expect(deletedRows).toEqual([['r1']])
    expect(out).toMatchObject({ deleted: 1, screenshotsDeleted: 1, keptIds: [] })
  })

  it('app deletion deletes its own files, never another app\'s, and is not stopped by one', async () => {
    const { db, removed } = database([{ id: 'r1', screenshot_path: ownShot, replay_path: FOREIGN[0] }, { id: 'r2', screenshot_path: null, replay_path: own }])
    expect(await deleteProjectScreenshots(db, MINE)).toEqual({ deleted: 2, failed: 0 })
    expect(removed).toEqual([`screenshots/${MINE}/a1.png`, `screenshots/${MINE}/replays/a1.json`])
  })
})
