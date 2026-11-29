/**
 * FILE: region-routing-cache.test.ts
 * PURPOSE: lookupProjectRegion kept only found rows, so every SDK request
 *          from a project without a region_routing row (nearly all of them)
 *          read the table: ~100 reads an hour on 2026-11-29. "No region" is
 *          now kept for the same 5 minutes; a failed read is not kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))

const region = await import('../../supabase/functions/_shared/region.ts')

function db(seed: Array<Record<string, unknown>>, failing = false): FakeDb {
  return makeFakeDb({ region_routing: seed }, { failRead: (t) => (failing && t === 'region_routing' ? 'connection reset' : null) })
}

beforeEach(() => region.clearRegionCache())

describe('lookupProjectRegion', () => {
  it('keeps "no region" so a project without a row is read once per 5 minutes', async () => {
    const d = db([])
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion('p1')).toBeNull()
    expect(await region.lookupProjectRegion('p1')).toBeNull()
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('still keeps a found region', async () => {
    const d = db([{ project_id: 'p2', region: 'eu' }])
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion('p2')).toBe('eu')
    expect(await region.lookupProjectRegion('p2')).toBe('eu')
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed read', async () => {
    const d = db([], true)
    state.db = d
    const from = vi.spyOn(d, 'from')
    expect(await region.lookupProjectRegion('p3')).toBeNull()
    expect(await region.lookupProjectRegion('p3')).toBeNull()
    expect(from).toHaveBeenCalledTimes(2)
  })
})
