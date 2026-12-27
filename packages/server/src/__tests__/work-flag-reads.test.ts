/**
 * FILE: packages/server/src/__tests__/work-flag-reads.test.ts
 * PURPOSE: The worker flags' reads run side by side (api/routes/work-flag-reads.ts): Home waited
 *          for seven round trips one after another. The flags and the failures stay the same.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))

let reads: typeof import('../../supabase/functions/api/routes/work-flag-reads.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  reads = await import('../../supabase/functions/api/routes/work-flag-reads.ts')
})

const NOW = new Date('2026-12-20T04:00:00Z')
const P = '50000001-0000-4000-8000-000000000000'
const at = (hours: number) => new Date(NOW.getTime() + hours * 3600_000).toISOString()

function seed(options: Parameters<typeof makeFakeDb>[1] = {}) {
  const host = (id: string, owner: string) => ({ id, owner_user_id: owner, api_key_id: `key-${id}`, host_id: `m-${id}`, hostname: `pc-${id}`, platform: 'linux', last_heartbeat_at: at(-0.01), status: {}, revoked_at: null })
  return makeFakeDb({
    projects: [{ id: P, organization_id: null }],
    // One machine serves the app's lane (a teammate's), the other is the caller's own, without a lane.
    work_hosts: [host('h1', 'user-b'), host('h2', 'user-a')],
    work_lanes: [{ id: 'l1', host_id: 'h1', project_id: P, name: 'main', model: null, mode: 'fix', concurrency: 1, paused: false, stop_at: at(48), drain: false, prune_own: false, status: {} }],
    work_queue: [{ lane_id: 'l1' }, { lane_id: 'l1' }],
    work_claims: [],
    project_api_keys: [],
    fix_attempts: [],
    byok_keys: [{ id: 'k1', label: 'cloud key', provider_slug: 'cursor', status: 'active', project_id: P, organization_id: null, owner_user_id: null, exhausted_until: null, created_at: at(-900), credits_expire_at: at(72) }],
  } as never, options)
}

/** The same database, with one table's answers held back until `release()`. */
function holding(table: string) {
  const db = seed()
  const asked: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const held = (q: object): unknown => new Proxy(q, {
    get: (o, k) => {
      const v = Reflect.get(o, k, o) as unknown
      if (k === 'then') return (ok: never, no: never) => gate.then(() => q as PromiseLike<unknown>).then(ok, no)
      return typeof v === 'function' ? (...a: unknown[]) => { const out = v.apply(o, a) as object; return out === o ? held(o) : out } : v
    },
  })
  const from = (t: string) => { asked.push(t); const q = db.from(t); return t === table ? held(q) : q }
  return { db: { from } as never, asked, release }
}

describe('readWorkerFlags', () => {
  it('starts what needs only the apps and the caller before the lanes answer', async () => {
    const { db, asked, release } = holding('work_lanes')
    const flags = reads.readWorkerFlags(db, 'user-a', [P], NOW)
    await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining(['work_lanes', 'work_hosts', 'fix_attempts', 'projects', 'byok_keys'])))
    expect(asked).not.toContain('work_queue')
    release()
    await expect(flags).resolves.toEqual(await reads.readWorkerFlags(seed() as never, 'user-a', [P], NOW))
  })

  it('reads the runs beside the machines, not after them', async () => {
    const { db, asked, release } = holding('work_hosts')
    const flags = reads.readWorkerFlags(db, 'user-a', [P], NOW)
    await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining(['work_queue', 'work_claims'])))
    release()
    expect((await flags).lanes).toMatchObject([{ id: 'l1', queued: 2 }])
  })

  it('warns about a lane that stops and a key whose credits end within 7 days', async () => {
    const said = async (keyEndsIn: number) => {
      const db = seed()
      Object.assign(db.table('byok_keys')[0]!, { credits_expire_at: at(keyEndsIn) })
      return JSON.stringify((await reads.readWorkerFlags(db as never, 'user-a', [P], NOW)).flags)
    }
    // The flag names what ends first: the lane in 48 h, or a key before it.
    expect(await said(72)).toContain("Lane main's stop date")
    expect(await said(24)).toContain('cloud key')
  })

  it('no worker tables yet reads as no workers; a failed read throws', async () => {
    const missing = seed({ failRead: (t) => (t.startsWith('work_') ? { code: '42P01', message: 'relation does not exist' } : null) })
    await expect(reads.readWorkerFlags(missing as never, 'user-a', [P], NOW)).resolves.toEqual({ flags: [], lanes: [] })
    const fails = (table: string) => reads.readWorkerFlags(seed({ failRead: (t) => (t === table ? 'timeout' : null) }) as never, 'user-a', [P], NOW)
    await expect(fails('work_lanes')).rejects.toThrow('Could not read the lanes.')
    await expect(fails('work_hosts')).rejects.toThrow('Could not read the workers.')
    await expect(fails('work_claims')).rejects.toThrow('Could not read the runs.')
  })

  it('a key read that fails leaves out the keys only', async () => {
    const db = seed({ failRead: (t) => (t === 'byok_keys' ? 'timeout' : null) })
    Object.assign(db.table('byok_keys')[0]!, { credits_expire_at: at(24) })
    const { flags } = await reads.readWorkerFlags(db as never, 'user-a', [P], NOW)
    const said = JSON.stringify(flags)
    expect(said).toContain("Lane main's stop date")
    expect(said).not.toContain('cloud key')
  })
})
