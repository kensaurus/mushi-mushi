/**
 * FILE: packages/server/src/__tests__/store-name.test.ts
 * PURPOSE: The app name as the stores give it (ADR 0126, owner 2026-12-06:
 *          "help her take photo" became "Cheezu" in both stores and the
 *          console kept the old name). The short-name rule on the five live
 *          store titles of 2026-12-06, change detection (first sighting,
 *          unchanged, changed, another listing), the follow rule (off by
 *          default, Play first) and the console's suggestions.
 */

import { describe, expect, it } from 'vitest'
import {
  followedStoreName,
  mergeStoreNames,
  readStoreNames,
  shortStoreName,
  storeNameSuggestions,
  storeTitles,
  type StoreNames,
} from '../../supabase/functions/_shared/store-name.ts'

describe('shortStoreName', () => {
  it('cuts the live store titles of 2026-12-06 at the first separator', () => {
    expect(shortStoreName('Cheezu – Disposable Camera')).toBe('Cheezu')
    expect(shortStoreName('glot.it – Learn Thai')).toBe('glot.it')
    expect(shortStoreName('lets-talk – Reply & Rehearse')).toBe('lets-talk')
    expect(shortStoreName('the wanting mind – Living Book')).toBe('the wanting mind')
    expect(shortStoreName('yen-yen: Kakeibo Budget App')).toBe('yen-yen')
    expect(shortStoreName('help her take photo')).toBe('help her take photo')
  })

  it('knows the em dash, the spaced hyphen and the bar, and keeps hyphens inside words', () => {
    expect(shortStoreName('Foo — Bar')).toBe('Foo')
    expect(shortStoreName('Foo - Bar - Baz')).toBe('Foo')
    expect(shortStoreName('Foo | Bar')).toBe('Foo')
    expect(shortStoreName('re-run-it')).toBe('re-run-it')
    expect(shortStoreName('10:30 Timer')).toBe('10:30 Timer')
  })

  it('keeps the whole title when the cut leaves nothing, trims, and caps at 120 characters', () => {
    expect(shortStoreName(': Only a subtitle')).toBe(': Only a subtitle')
    expect(shortStoreName('  Spaced   Name  ')).toBe('Spaced Name')
    expect(shortStoreName('x'.repeat(200))).toHaveLength(120)
  })
})

const apple = (title: string, storefront = 'us', id = '1'): StoreNames => ({ app_store: { id, storefront, title } })
const play = (title: string, id = 'p.q'): StoreNames => ({ google_play: { id, title } })

describe('mergeStoreNames', () => {
  it('a first sighting is recorded, never a change', () => {
    expect(mergeStoreNames({}, { ...apple('A'), ...play('B') })).toEqual({ names: { ...apple('A'), ...play('B') }, dirty: true, changed: [] })
  })

  it('unchanged titles are not dirty', () => {
    expect(mergeStoreNames(apple('A'), apple('A'))).toEqual({ names: apple('A'), dirty: false, changed: [] })
  })

  it('a new title on the same listing is a change', () => {
    expect(mergeStoreNames({ ...apple('A'), ...play('B') }, { ...apple('A2'), ...play('B') })).toMatchObject({ dirty: true, changed: ['app_store'] })
  })

  it('another storefront or app id is a new listing: recorded, not a change', () => {
    expect(mergeStoreNames(apple('A', 'us'), apple('B', 'jp'))).toEqual({ names: apple('B', 'jp'), dirty: true, changed: [] })
    expect(mergeStoreNames(play('A', 'x.y'), play('B', 'z.w'))).toEqual({ names: play('B', 'z.w'), dirty: true, changed: [] })
  })

  it('a store that was not read keeps its last title', () => {
    expect(mergeStoreNames({ ...apple('A'), ...play('B') }, apple('A'))).toEqual({ names: { ...apple('A'), ...play('B') }, dirty: false, changed: [] })
  })
})

describe('followedStoreName', () => {
  const changedBoth = mergeStoreNames({ ...apple('Old'), ...play('Old') }, { ...apple('Apple New – sub'), ...play('Play New – sub') })

  it('renames nothing when following is off', () => {
    expect(followedStoreName('Old', false, changedBoth)).toBeNull()
  })

  it('follows Play first when both stores changed', () => {
    expect(followedStoreName('Old', true, changedBoth)).toEqual({ name: 'Play New', source: 'google_play', title: 'Play New – sub' })
  })

  it('does nothing on a first sighting, or when the short name is already the name', () => {
    expect(followedStoreName('Old', true, mergeStoreNames({}, play('Cheezu – Disposable Camera')))).toBeNull()
    expect(followedStoreName('Cheezu', true, mergeStoreNames(play('Cheezu'), play('Cheezu – Disposable Camera')))).toBeNull()
  })
})

describe('storeNameSuggestions', () => {
  it('suggests the short store names that differ from the project name, Play first, once each', () => {
    const names = { ...apple('help her take photo'), ...play('Cheezu – Disposable Camera') }
    expect(storeNameSuggestions('help her take photo', names)).toEqual(['Cheezu'])
    expect(storeNameSuggestions('the-wanting-mind', apple('the wanting mind – Living Book'))).toEqual(['the wanting mind'])
    expect(storeNameSuggestions('glot.it', { ...apple('glot.it – Learn Thai'), ...play('glot.it – Learn Thai') })).toEqual([])
    expect(storeNameSuggestions('x', { ...apple('Cheezu – A'), ...play('Cheezu – B') })).toEqual(['Cheezu'])
    expect(storeNameSuggestions('x', { ...apple('Apple'), ...play('Play') })).toEqual(['Play', 'Apple'])
  })

  it('reads stored JSON defensively and lists full titles by store', () => {
    expect(readStoreNames(null)).toEqual({})
    expect(readStoreNames({ app_store: { id: 1, title: 'x' }, google_play: { id: 'p', title: '' }, other: {} })).toEqual({})
    expect(storeTitles(readStoreNames({ app_store: { id: '1', storefront: 'us', title: 'A' } }))).toEqual({ app_store: 'A' })
  })
})
