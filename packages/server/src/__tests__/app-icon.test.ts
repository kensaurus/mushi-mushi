/**
 * FILE: packages/server/src/__tests__/app-icon.test.ts
 * PURPOSE: Each app's own icon for Portfolio cards and the switcher
 *          (_shared/app-icon.ts, owner 2026-10-14): store ids come from the
 *          connector snapshots, the App Store icon wins over Play, only store
 *          hosts are trusted, an outage is never stored as "no icon", and the
 *          portfolio read refreshes stale icons without blocking the page.
 *          The same lookups keep each store's title (ADR 0126): a project
 *          that follows its store is renamed when a title changes, through
 *          the audited write path; a first sighting is only recorded.
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

import {
  ICON_FORCE_MIN_MS,
  ICON_REFRESH_MS,
  iconsDue,
  isStoreIconUrl,
  refreshAppIcons,
  resolveStoreListings,
  storeIdsFromSnapshots,
} from '../../supabase/functions/_shared/app-icon.ts'

const ITUNES = (icon: string, name = 'glot.it') => JSON.stringify({ results: [{ trackName: name, sellerName: 'K', artworkUrl512: icon }] })
const PLAY = (icon: string, name = 'glot.it') =>
  `<html><script type="application/ld+json">${JSON.stringify({ '@type': 'SoftwareApplication', name, image: icon })}</script></html>`
const res = (status: number, text = '') => ({ status, text, headers: new Headers(), finalUrl: '' })

const APPLE_ICON = 'https://is1-ssl.mzstatic.com/image/thumb/Purple/AppIcon/512x512bb.jpg'
const PLAY_ICON = 'https://play-lh.googleusercontent.com/abc=w480'

describe('storeIdsFromSnapshots', () => {
  it('reads App Store ids and Play packages from the connector snapshots', () => {
    expect(
      storeIdsFromSnapshots([
        { kind: 'app_store_connect', snapshot: { facts: { apps: [{ appleId: '6761582648' }, { appleId: 'not-a-number' }] } } },
        { kind: 'play_console', snapshot: { facts: { apps: [{ package: 'com.glotit.app' }] } } },
        { kind: 'github', snapshot: { facts: { apps: [{ appleId: '1234567' }] } } },
      ]),
    ).toEqual({ appleIds: ['6761582648'], packages: ['com.glotit.app'] })
  })
})

describe('resolveStoreListings', () => {
  it('prefers the App Store icon, and still reads the Play title (the canonical name, ADR 0126)', async () => {
    const fetcher = vi.fn(async (url: string) => (url.includes('itunes') ? res(200, ITUNES(APPLE_ICON, 'help her take photo')) : res(200, PLAY(PLAY_ICON, 'Cheezu – Disposable Camera'))))
    await expect(resolveStoreListings({ appleIds: ['1'], packages: ['p.q'] }, fetcher)).resolves.toEqual({
      icon: { url: APPLE_ICON, source: 'app_store' },
      complete: true,
      names: {
        app_store: { id: '1', storefront: 'us', title: 'help her take photo' },
        google_play: { id: 'p.q', title: 'Cheezu – Disposable Camera' },
      },
    })
    // One iTunes read and one Play read: Play used to be skipped once the App Store gave an icon.
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('a Play outage never makes an App Store icon incomplete, and leaves the Play title unread', async () => {
    const fetcher = async (url: string) => (url.includes('itunes') ? res(200, ITUNES(APPLE_ICON)) : res(503))
    await expect(resolveStoreListings({ appleIds: ['1'], packages: ['p.q'] }, fetcher)).resolves.toEqual({
      icon: { url: APPLE_ICON, source: 'app_store' },
      complete: true,
      names: { app_store: { id: '1', storefront: 'us', title: 'glot.it' } },
    })
  })

  it('asks a storefront first: the bare lookup is a stale cache (lets-talk 1.3.2 vs 1.4.0, 2026-11-18)', async () => {
    const urls: string[] = []
    const fetcher = async (url: string) => {
      urls.push(url)
      return url.includes('country=') ? res(200, ITUNES(APPLE_ICON)) : res(200, ITUNES('https://is1-ssl.mzstatic.com/old.png'))
    }
    await expect(resolveStoreListings({ appleIds: ['6799392790'], packages: [] }, fetcher)).resolves.toMatchObject({ icon: { url: APPLE_ICON, source: 'app_store' }, complete: true })
    expect(urls).toEqual(['https://itunes.apple.com/lookup?id=6799392790&country=us'])
  })

  it('tries jp, then the bare lookup, for an app the us storefront does not sell', async () => {
    const urls: string[] = []
    const fetcher = async (url: string) => {
      urls.push(url)
      return url.endsWith('country=us') || url.endsWith('country=jp') ? res(200, '{"resultCount":0,"results":[]}') : res(200, ITUNES(APPLE_ICON))
    }
    // The title keeps the storefront that answered: a different one later is another listing, not a rename.
    await expect(resolveStoreListings({ appleIds: ['1'], packages: [] }, fetcher)).resolves.toMatchObject({ icon: { url: APPLE_ICON }, names: { app_store: { id: '1', storefront: '' } } })
    expect(urls).toEqual(['https://itunes.apple.com/lookup?id=1&country=us', 'https://itunes.apple.com/lookup?id=1&country=jp', 'https://itunes.apple.com/lookup?id=1'])
  })

  it('falls back to the Play icon, and never trusts a non-store host', async () => {
    const fetcher = async (url: string) => (url.includes('itunes') ? res(200, ITUNES('https://evil.example/x.png')) : res(200, PLAY(PLAY_ICON)))
    await expect(resolveStoreListings({ appleIds: ['1'], packages: ['p.q'] }, fetcher)).resolves.toMatchObject({
      icon: { url: PLAY_ICON, source: 'google_play' },
      complete: true,
    })
    expect(isStoreIconUrl('http://is1-ssl.mzstatic.com/a.png')).toBe(false)
  })

  it('marks a store outage incomplete, so "no icon" is not stored', async () => {
    await expect(resolveStoreListings({ appleIds: ['1'], packages: [] }, async () => res(503))).resolves.toEqual({ icon: null, complete: false, names: {} })
    await expect(
      resolveStoreListings({ appleIds: ['1'], packages: [] }, async () => {
        throw new Error('timeout')
      }),
    ).resolves.toEqual({ icon: null, complete: false, names: {} })
    await expect(resolveStoreListings({ appleIds: [], packages: [] }, async () => res(200))).resolves.toEqual({ icon: null, complete: true, names: {} })
  })
})

describe('iconsDue', () => {
  const now = new Date('2026-10-14T00:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()

  it('picks never-checked and day-old icons only', () => {
    // A day, not a week (owner, 2026-11-17): a new store icon shows by the next day.
    expect(ICON_REFRESH_MS).toBe(86_400_000)
    expect(iconsDue([{ id: 'a', icon_checked_at: null }, { id: 'b', icon_checked_at: ago(ICON_REFRESH_MS + 1000) }, { id: 'c', icon_checked_at: ago(2 * 3600_000) }], now)).toEqual(['a', 'b'])
  })

  it('a forced refresh re-checks icons over ten minutes old, never one checked just now', () => {
    const rows = [
      { id: 'two-hours', icon_checked_at: ago(2 * 3600_000) },
      { id: 'one-minute', icon_checked_at: ago(60_000) },
      { id: 'never', icon_checked_at: null },
    ]
    expect(ICON_FORCE_MIN_MS).toBe(10 * 60_000)
    expect(iconsDue(rows, now, { force: true })).toEqual(['two-hours', 'never'])
    expect(iconsDue(rows, now)).toEqual(['never'])
  })
})

describe('refreshAppIcons', () => {
  type ProjectRow = { id: string; name: string | null; store_names: unknown; name_follows_store: boolean }
  function fakeDb(snapshots: Array<{ project_id: string; kind: string; snapshot: unknown }>, projects: ProjectRow[] = []) {
    const updates: Array<{ id: string; patch: Record<string, unknown> }> = []
    const audits: Array<Record<string, unknown>> = []
    const rows = new Map(projects.map((p) => [p.id, { ...p, slug: p.id }]))
    const db = {
      from(table: string) {
        if (table === 'connector_snapshots') {
          const q = { select: () => q, in: () => q, eq: () => q, then: (r: (v: unknown) => void) => r({ data: snapshots, error: null }) }
          return q
        }
        if (table === 'audit_logs') {
          return { insert: async (row: Record<string, unknown>) => (audits.push(row), { error: null }) }
        }
        return {
          select: () => ({ in: async () => ({ data: [...rows.values()], error: null }) }),
          update: (patch: Record<string, unknown>) => ({
            eq: (_c: string, id: string) => {
              updates.push({ id, patch })
              const row = rows.get(id)
              if (row) Object.assign(row, patch)
              const done = { error: null }
              // updateProjectNaming reads the row back; the icon write awaits the eq() directly.
              return Object.assign(Promise.resolve(done), {
                select: () => ({ single: async () => ({ data: row ? { id, name: row.name, slug: row.slug, name_follows_store: row.name_follows_store } : null, error: row ? null : { message: 'no row' } }) }),
              })
            },
          }),
        }
      },
    }
    return { db, updates, audits, rows }
  }

  it('stores the icon, stamps a project with no store as checked, and skips one whose store was down', async () => {
    const { db, updates } = fakeDb([
      { project_id: 'p1', kind: 'app_store_connect', snapshot: { facts: { apps: [{ appleId: '111111' }] } } },
      { project_id: 'p3', kind: 'app_store_connect', snapshot: { facts: { apps: [{ appleId: '333333' }] } } },
    ])
    const fetcher = async (url: string) => (url.includes('111111') ? res(200, ITUNES(APPLE_ICON)) : res(503))
    const now = new Date('2026-10-14T00:00:00Z')
    const saved = await refreshAppIcons(db as never, ['p1', 'p2', 'p3'], fetcher, now)
    // What was stored, so a forced refresh can show it at once; p3 kept its old value.
    expect([...saved]).toEqual([['p1', APPLE_ICON], ['p2', null]])
    expect(updates).toEqual([
      { id: 'p1', patch: { icon_url: APPLE_ICON, icon_source: 'app_store', icon_checked_at: now.toISOString() } },
      { id: 'p2', patch: { icon_url: null, icon_source: null, icon_checked_at: now.toISOString() } },
    ])
  })

  const HHTP = [
    { project_id: 'hh', kind: 'app_store_connect', snapshot: { facts: { apps: [{ appleId: '222222' }] } } },
    { project_id: 'hh', kind: 'play_console', snapshot: { facts: { apps: [{ package: 'com.hhtp.app' }] } } },
  ]
  const stores = (apple: string, play: string) => async (url: string) =>
    url.includes('itunes') ? res(200, ITUNES(APPLE_ICON, apple)) : res(200, PLAY(PLAY_ICON, play))
  const now = new Date('2026-12-06T00:00:00Z')
  const seen = (apple: string, play: string) => ({
    app_store: { id: '222222', storefront: 'us', title: apple },
    google_play: { id: 'com.hhtp.app', title: play },
  })

  it('a first sighting only records the store titles, even when the project follows its store', async () => {
    const { db, rows, audits } = fakeDb(HHTP, [{ id: 'hh', name: 'help her take photo', store_names: null, name_follows_store: true }])
    await refreshAppIcons(db as never, ['hh'], stores('help her take photo', 'Cheezu – Disposable Camera'), now)
    expect(rows.get('hh')!.name).toBe('help her take photo')
    expect(rows.get('hh')!.store_names).toEqual(seen('help her take photo', 'Cheezu – Disposable Camera'))
    expect(audits).toEqual([])
  })

  it('unchanged titles write nothing new', async () => {
    const { db, updates } = fakeDb(HHTP, [{ id: 'hh', name: 'help her take photo', store_names: seen('help her take photo', 'Cheezu'), name_follows_store: true }])
    await refreshAppIcons(db as never, ['hh'], stores('help her take photo', 'Cheezu'), now)
    expect(updates).toEqual([{ id: 'hh', patch: { icon_url: APPLE_ICON, icon_source: 'app_store', icon_checked_at: now.toISOString() } }])
  })

  it('a changed title renames a project that follows its store, audited as the system with source store', async () => {
    const { db, rows, audits } = fakeDb(HHTP, [{ id: 'hh', name: 'help her take photo', store_names: seen('help her take photo', 'Cheezu – Disposable Camera'), name_follows_store: true }])
    await refreshAppIcons(db as never, ['hh'], stores('Cheezu – Disposable Camera', 'Cheezu – Disposable Camera'), now)
    expect(rows.get('hh')!.name).toBe('Cheezu')
    expect(rows.get('hh')!.store_names).toEqual(seen('Cheezu – Disposable Camera', 'Cheezu – Disposable Camera'))
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      project_id: 'hh',
      actor_id: '00000000-0000-0000-0000-000000000000',
      actor_type: 'system',
      action: 'settings.updated',
      resource_type: 'project',
      resource_id: 'hh',
      metadata: { previousName: 'help her take photo', name: 'Cheezu', source: 'store', store: 'app_store', storeTitle: 'Cheezu – Disposable Camera' },
    })
  })

  it('with following off, a changed title is recorded and nothing is renamed', async () => {
    const { db, rows, audits } = fakeDb(HHTP, [{ id: 'hh', name: 'help her take photo', store_names: seen('help her take photo', 'Cheezu'), name_follows_store: false }])
    await refreshAppIcons(db as never, ['hh'], stores('Cheezu – Disposable Camera', 'Cheezu'), now)
    expect(rows.get('hh')!.name).toBe('help her take photo')
    expect((rows.get('hh')!.store_names as { app_store: { title: string } }).app_store.title).toBe('Cheezu – Disposable Camera')
    expect(audits).toEqual([])
  })

  it('another storefront answering is a first sighting, not a rename', async () => {
    const before = { app_store: { id: '222222', storefront: 'us', title: 'help her take photo' } }
    const { db, rows, audits } = fakeDb([HHTP[0]!], [{ id: 'hh', name: 'help her take photo', store_names: before, name_follows_store: true }])
    // us is down today; jp answers with its own title.
    const fetcher = async (url: string) => (url.endsWith('country=us') ? res(503) : res(200, ITUNES(APPLE_ICON, '写真を撮って')))
    await refreshAppIcons(db as never, ['hh'], fetcher, now)
    expect(rows.get('hh')!.name).toBe('help her take photo')
    expect(rows.get('hh')!.store_names).toEqual({ app_store: { id: '222222', storefront: 'jp', title: '写真を撮って' } })
    expect(audits).toEqual([])
  })

  it('a store that did not answer keeps its last title', async () => {
    const { db, rows } = fakeDb(HHTP, [{ id: 'hh', name: 'help her take photo', store_names: seen('help her take photo', 'Cheezu'), name_follows_store: true }])
    const fetcher = async (url: string) => (url.includes('itunes') ? res(200, ITUNES(APPLE_ICON, 'help her take photo')) : res(503))
    await refreshAppIcons(db as never, ['hh'], fetcher, now)
    expect(rows.get('hh')!.store_names).toEqual(seen('help her take photo', 'Cheezu'))
    expect(rows.get('hh')!.name).toBe('help her take photo')
  })
})
