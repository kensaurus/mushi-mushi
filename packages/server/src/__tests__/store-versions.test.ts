/**
 * The versions in both stores (store-versions.ts), read from stored snapshots: the version on
 * sale, a newer one with its state, and "not checked" for whatever was not read. A failed read
 * and a missing connection never look the same, and nothing reads as released on a guess.
 * Then the daily store pass (store-snapshots.ts) that keeps those snapshots a day old at most.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let sv: typeof import('../../supabase/functions/_shared/store-versions.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  sv = await import('../../supabase/functions/_shared/store-versions.ts')
})

const v = (version: string, state: string, platform: string | null = null) => ({ version, state, createdDate: null, platform })
const production = (...releases: Array<{ name: string | null; versionCodes: string[]; status: string; userFraction?: number }>) =>
  [{ track: 'internal', releases: [{ name: '9.9.9', versionCodes: ['999'], status: 'completed', userFraction: null }] }, { track: 'production', releases: releases.map((r) => ({ userFraction: null, ...r })) }]
const review = (...releases: Array<[string, string[]]>) => ({ state: 'read' as const, releases: releases.map(([state, versionCodes]) => ({ name: null, versionCodes, state })) })

describe('App Store versions', () => {
  it('takes the highest released version, because Apple keeps older ones as ready for distribution', () => {
    expect(sv.appStoreVersions([v('1.9.0', 'READY_FOR_DISTRIBUTION'), v('1.10.0', 'READY_FOR_DISTRIBUTION'), v('1.2.0', 'REPLACED_WITH_NEW_VERSION')]))
      .toEqual({ live: { version: '1.10.0', state: 'released', rolloutPct: null }, next: null })
  })

  it('shows a newer version with its state, and leaves an older rejected one out', () => {
    expect(sv.appStoreVersions([v('2.1.0', 'WAITING_FOR_REVIEW'), v('2.0.0', 'READY_FOR_DISTRIBUTION')]).next).toMatchObject({ version: '2.1.0', state: 'waiting_for_review' })
    expect(sv.appStoreVersions([v('2.0.0', 'READY_FOR_DISTRIBUTION'), v('1.9.5', 'REJECTED')]).next).toBeNull()
  })

  it.each([
    ['PREPARE_FOR_SUBMISSION', 'preparing'],
    ['READY_FOR_REVIEW', 'not_sent'],
    ['WAITING_FOR_EXPORT_COMPLIANCE', 'export_check'],
    ['IN_REVIEW', 'in_review'],
    ['ACCEPTED', 'part_accepted'],
    ['REJECTED', 'rejected'],
    ['METADATA_REJECTED', 'text_rejected'],
    ['INVALID_BINARY', 'build_refused'],
    ['DEVELOPER_REJECTED', 'withdrawn'],
    ['PENDING_DEVELOPER_RELEASE', 'approved'],
    ['PENDING_APPLE_RELEASE', 'approved_held'],
    ['PROCESSING_FOR_DISTRIBUTION', 'going_live'],
    ['SOMETHING_APPLE_ADDS_LATER', 'unknown'],
  ])('%s is %s, and never on sale', (state, want) => {
    expect(sv.appStoreVersions([v('1.0.0', state)])).toEqual({ live: null, next: { version: '1.0.0', state: want, rolloutPct: null } })
  })

  it('reads the iPhone versions when the app is also on the Mac', () => {
    expect(sv.appStoreVersions([v('8.0.0', 'READY_FOR_DISTRIBUTION', 'MAC_OS'), v('3.0.0', 'READY_FOR_DISTRIBUTION', 'IOS')]).live?.version).toBe('3.0.0')
  })
})

describe('Google Play versions', () => {
  it('says released only when Google says the release is published', () => {
    const tracks = production({ name: '412 (2.0.0)', versionCodes: ['412'], status: 'completed' })
    expect(sv.playVersions(tracks, review(['PUBLISHED', ['412']]))).toEqual({ live: { version: '2.0.0', state: 'released', rolloutPct: null }, next: null, reviewKnown: true })
    // A release for everyone reads "completed" while Google still reviews it.
    expect(sv.playVersions(tracks, review(['IN_REVIEW', ['412']]))).toMatchObject({ live: null, next: { version: '2.0.0', state: 'in_review' }, reviewKnown: true })
    // Readings from before the review state was read, and a refused one.
    for (const r of [undefined, { state: 'unknown' as const, reason: 'no' }]) {
      expect(sv.playVersions(tracks, r)).toMatchObject({ live: { version: '2.0.0', state: 'for_everyone' }, reviewKnown: false })
    }
  })

  it('keeps the version people have while a newer one is in review', () => {
    const got = sv.playVersions(production({ name: '2.1.0', versionCodes: ['420'], status: 'completed' }), {
      state: 'read',
      releases: [{ name: '2.0.0', versionCodes: ['412'], state: 'PUBLISHED' }, { name: '2.1.0', versionCodes: ['420'], state: 'IN_REVIEW' }],
    })
    expect(got).toMatchObject({ live: { version: '2.0.0', state: 'released' }, next: { version: '2.1.0', state: 'in_review' } })
  })

  it('shows a staged rollout beside the full release, a halted one, and a draft without a build', () => {
    const full = { name: '2.0.0', versionCodes: ['412'], status: 'completed' }
    const both = review(['PUBLISHED', ['412']], ['PUBLISHED', ['420']])
    expect(sv.playVersions(production({ name: '2.1.0', versionCodes: ['420'], status: 'inProgress', userFraction: 0.2 }, full), both).next).toEqual({ version: '2.1.0', state: 'rolling_out', rolloutPct: 20 })
    expect(sv.playVersions(production({ name: '2.1.0', versionCodes: ['420'], status: 'halted', userFraction: 0.05 }, full), both).next).toEqual({ version: '2.1.0', state: 'halted', rolloutPct: 5 })
    expect(sv.playVersions(production({ name: null, versionCodes: [], status: 'draft' }, full), both)).toMatchObject({ next: { version: null, state: 'draft' }, reviewKnown: true })
    // An old draft under the live build is not a newer version.
    expect(sv.playVersions(production({ name: '1.0.0', versionCodes: ['100'], status: 'draft' }, full), both).next).toBeNull()
  })

  it.each([['NOT_APPROVED', 'rejected'], ['APPROVED_NOT_PUBLISHED', 'approved'], ['NOT_SENT_FOR_REVIEW', 'not_sent'], ['QUEUED', 'queued'], ['SOMETHING_NEW', 'unknown']])('%s is %s', (state, want) => {
    expect(sv.playVersions(production({ name: '2.0.0', versionCodes: ['412'], status: 'completed' }), review([state, ['412']]))).toMatchObject({ live: null, next: { state: want } })
  })
})

const NOW = '2026-10-20T03:35:00.000Z'
const ios = (project_id: string, over: Record<string, unknown> = {}) => ({
  project_id, kind: 'app_store_connect', is_current: true, ok: true, error: null, observed_at: NOW,
  snapshot: { facts: { apps: [{ projectId: project_id, versions: [v('2.1.0', 'IN_REVIEW'), v('2.0.0', 'READY_FOR_DISTRIBUTION')] }] } }, ...over,
})
const bound = (project_id: string, kind: string) => ({ project_id, connector_instances: { kind } })

describe('loadStoreLines', () => {
  const load = async (tables: Record<string, unknown[]>, ids: string[], opts = {}) => sv.loadStoreLines(makeFakeDb(tables as never, opts) as never, ids)

  it('tells a reading, a failed read, a first read still to come, no connection and no phone app apart', async () => {
    const { lines, error } = await load({
      connector_snapshots: [ios('read'), ios('failed', { ok: false, snapshot: null, error: 'App Store Connect rejected the credential.' })],
      connector_bindings: [bound('read', 'app_store_connect'), bound('failed', 'app_store_connect'), bound('fresh', 'play_console'), bound('web', 'stripe')],
      connector_instances: [],
      app_recipe_snapshots: [{ project_id: 'unlinked', is_current: true, manifest: { app: { ids: { bundleId: 'com.example.app', androidPackage: 'com.example.app' } } } }],
      projects: [{ id: 'web', store_names: null }],
    }, ['read', 'failed', 'fresh', 'unlinked', 'web'])
    expect(error).toBeNull()
    expect(lines.get('read')).toEqual([{ store: 'app_store', status: 'read', readAt: NOW, reason: null, reviewKnown: true, live: { version: '2.0.0', state: 'released', rolloutPct: null }, next: { version: '2.1.0', state: 'in_review', rolloutPct: null } }])
    expect(lines.get('failed')).toMatchObject([{ status: 'not_checked', readAt: NOW, reason: 'App Store Connect rejected the credential.', live: null, next: null }])
    expect(lines.get('fresh')).toMatchObject([{ store: 'google_play', status: 'not_checked', readAt: null }])
    expect(lines.get('unlinked')!.map((l) => [l.store, l.status])).toEqual([['app_store', 'not_connected'], ['google_play', 'not_connected']])
    expect(lines.get('web')).toEqual([])
  })

  it('hands a failed database read back instead of "not connected"', async () => {
    for (const table of ['connector_snapshots', 'connector_bindings', 'connector_instances', 'app_recipe_snapshots', 'projects']) {
      expect((await load({}, ['p'], { failRead: (t: string) => (t === table ? 'timeout' : null) })).error?.message, table).toBe('timeout')
    }
  })

  it('takes "in review" and the rollout from the reading it shows, with its age', async () => {
    const { lines } = await load({ connector_snapshots: [ios('p')], connector_bindings: [bound('p', 'app_store_connect')] }, ['p'])
    expect(sv.storeStage(lines.get('p')!)).toEqual({ inReview: true, rolloutPct: null, readAt: NOW })
    expect(sv.storeStage([])).toEqual({ inReview: null, rolloutPct: null, readAt: null })
    // Google alone, with its review state not read, is not "nothing in review".
    const play = { store: 'google_play' as const, status: 'read' as const, readAt: NOW, reason: null, reviewKnown: false, live: { version: '2.0.0', state: 'for_everyone' as const, rolloutPct: null }, next: null }
    expect(sv.storeStage([play]).inReview).toBeNull()
    expect(sv.storeStage([{ ...play, next: { version: '2.1.0', state: 'rolling_out', rolloutPct: 20 } }])).toMatchObject({ rolloutPct: 20, readAt: NOW })
  })
})
