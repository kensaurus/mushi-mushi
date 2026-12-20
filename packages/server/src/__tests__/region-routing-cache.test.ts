/**
 * FILE: region-routing-cache.test.ts
 * PURPOSE: lookupProjectRegion kept only found rows, so every SDK request
 *          from a project without a region_routing row (nearly all of them)
 *          read the table: ~100 reads an hour on 2026-11-29. "No region" is
 *          now kept for the same 5 minutes; a failed read is not kept.
 *          The id arrives before auth (X-Mushi-Project, /v1/region/resolve), so only
 *          project-id-shaped values are looked up, and the cache stays bounded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))

const region = await import('../../supabase/functions/_shared/region.ts')

function db(seed: Array<Record<string, unknown>>, failing = false): FakeDb {
  return makeFakeDb({ region_routing: seed }, { failRead: (t) => (failing && t === 'region_routing' ? 'connection reset' : null) })
}

const P1 = '10000000-0000-4000-8000-000000000001'
const P2 = '10000000-0000-4000-8000-000000000002'
const P3 = '10000000-0000-4000-8000-000000000003'
const uuid = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

beforeEach(() => region.clearRegionCache())

describe('lookupProjectRegion', () => {
  it('keeps "no region" so a project without a row is read once per 5 minutes', async () => {
    const d = db([])
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion(P1)).toBeNull()
    expect(await region.lookupProjectRegion(P1)).toBeNull()
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('still keeps a found region', async () => {
    const d = db([{ project_id: P2, region: 'eu' }])
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion(P2)).toBe('eu')
    expect(await region.lookupProjectRegion(P2)).toBe('eu')
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed read', async () => {
    const d = db([], true)
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion(P3)).toBeNull()
    expect(await region.lookupProjectRegion(P3)).toBeNull()
    expect(from).toHaveBeenCalledTimes(2)
  })

  it('neither reads nor keeps a value that is not a project id', async () => {
    const d = db([])
    state.db = d
    const from = vi.spyOn(d, 'from')
    for (const junk of ['p1', 'x'.repeat(5000), '../../etc', '']) expect(await region.lookupProjectRegion(junk)).toBeNull()
    expect(from).not.toHaveBeenCalled()
    expect(region.regionCacheSize()).toBe(0)
  })

  it(`never holds more than ${region.REGION_CACHE_MAX} projects, however many distinct ids arrive`, async () => {
    state.db = db([])
    for (let i = 0; i <= region.REGION_CACHE_MAX; i++) await region.lookupProjectRegion(uuid(i))
    expect(region.regionCacheSize()).toBeLessThanOrEqual(region.REGION_CACHE_MAX)
    expect(region.regionCacheSize()).toBeGreaterThan(0)
  })
})
