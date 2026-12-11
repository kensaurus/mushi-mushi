/**
 * FILE: packages/server/src/__tests__/signal-history.test.ts
 * PURPOSE: What the Signals tab collects and which guesses keep coming back
 *          (review r7 S3, 2026-12-10; _shared/signal-history.ts, migration
 *          20261216201000, served on GET /v1/admin/bug-trail/signals).
 *
 * Regression: the tab said "No signals." whether nothing was collected (6 of 8
 * apps: no session counted rage clicks), collected and none found, or the
 * read failed. And a guess that left after 14 days was never added up.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { loadPromiseHealthInputs } from '../../supabase/functions/_shared/promise-health-db.ts'
import {
  PERSISTENCE_LIMIT,
  SENTRY_IMPORT_FRESH_MS,
  buildCollection,
  persistenceGroupOf,
  readSignalHistory,
  sdkRageSource,
  sentryLink,
  type ArrivalRow,
} from '../../supabase/functions/_shared/signal-history.ts'

const ROOT = resolve(__dirname, '../../supabase')
const migration = readFileSync(resolve(ROOT, 'migrations/20261216201000_signal_persistence.sql'), 'utf8')
const helm = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations/20261216201000_signal_persistence.sql'), 'utf8')
const route = readFileSync(resolve(ROOT, 'functions/api/routes/bug-trail.ts'), 'utf8')
const signalsMigration = readFileSync(resolve(ROOT, 'migrations/20261130200000_report_signals.sql'), 'utf8')

const NOW = Date.parse('2026-12-10T12:00:00Z')
const P = '4000000d-0000-4000-8000-000000000001'
const Q = '4000000d-0000-4000-8000-000000000002'
const ORG = '4000000d-0000-4000-8000-0000000000aa'
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()

const arrival = (measure: string, n: number, project_id = P, last_at: string | null = hoursAgo(2)): ArrivalRow => ({ project_id, measure, n, last_at })
const byId = (sources: ReturnType<typeof buildCollection>) => Object.fromEntries(sources.map((s) => [s.id, s]))

describe('rage clicks counted by the web SDK: three states, never merged', () => {
  it('no session counted them: not collected (needs the SDK), even with sessions', () => {
    expect(sdkRageSource({ sessions: 929, counted: 0, rageClicks: 0 })).toMatchObject({ state: 'not_collected', reason: 'needs_sdk', sessions: 929, counted: 0 })
  })
  it('some sessions counted, none found: collecting', () => {
    expect(sdkRageSource({ sessions: 929, counted: 7, rageClicks: 0 })).toMatchObject({ state: 'collecting', found: 0, counted: 7, sessions: 929 })
  })
  it('rage clicks found: the count', () => {
    expect(sdkRageSource({ sessions: 929, counted: 7, rageClicks: 4 })).toMatchObject({ state: 'found', found: 4 })
  })
  it('a failed read is an error, not "not collected"', () => {
    expect(sdkRageSource(null)).toMatchObject({ state: 'error' })
  })
})

describe('Sentry and the code audit', () => {
  const base = { rage: { sessions: 0, counted: 0, rageClicks: 0 }, now: NOW }

  it('Sentry not connected and nothing filed: not collected, needs Sentry', () => {
    const s = byId(buildCollection({ ...base, sentry: { connected: 0, live: 0 }, arrivals: [] }))
    expect(s.sentry_behaviour).toMatchObject({ state: 'not_collected', reason: 'needs_sentry' })
    expect(s.sentry_kinds).toMatchObject({ state: 'not_collected', reason: 'needs_sentry' })
  })

  it('connected but no import for a day and nothing filed: says so', () => {
    const s = byId(buildCollection({ ...base, sentry: { connected: 1, live: 0 }, arrivals: [] }))
    expect(s.sentry_kinds).toMatchObject({ state: 'not_collected', reason: 'sentry_not_importing' })
  })

  it('a Sentry report filed in the window proves intake runs (a webhook, no auto-import): collecting', () => {
    const s = byId(buildCollection({ ...base, sentry: { connected: 0, live: 0 }, arrivals: [arrival('sentry_rows', 38)] }))
    expect(s.sentry_behaviour).toMatchObject({ state: 'collecting', found: 0 })
  })

  it('counts each kind, and the Sentry kinds one by one', () => {
    const s = byId(
      buildCollection({
        ...base,
        sentry: { connected: 1, live: 1 },
        arrivals: [arrival('arrivals:behaviour', 16), arrival('arrivals:web_vital', 12), arrival('arrivals:title_pattern', 2, Q), arrival('arrivals:code_audit', 5)],
      }),
    )
    expect(s.sentry_behaviour).toMatchObject({ state: 'found', found: 16 })
    expect(s.sentry_kinds).toMatchObject({ state: 'found', found: 14, byKind: { web_vital: 12, title_pattern: 2 } })
    expect(s.code_audit).toMatchObject({ state: 'found', found: 5 })
  })

  it('code audit with no finding in 30 days but one before: cannot tell (a run that finds nothing leaves no row)', () => {
    const s = byId(buildCollection({ ...base, sentry: { connected: 0, live: 0 }, arrivals: [arrival('code_audit_ever', 642, P, '2026-11-02T04:39:52Z')] }))
    expect(s.code_audit).toMatchObject({ state: 'unknown', found: 0, lastAt: '2026-11-02T04:39:52Z' })
  })

  it('code audit never filed anything: not run', () => {
    expect(byId(buildCollection({ ...base, sentry: null, arrivals: [] })).code_audit).toMatchObject({ state: 'not_collected', reason: 'not_run' })
  })

  it('an unreadable part is an error for its sources only', () => {
    const s = byId(buildCollection({ ...base, sentry: null, arrivals: null }))
    expect(s.sdk_rage!.state).toBe('not_collected')
    for (const id of ['sentry_behaviour', 'sentry_kinds', 'code_audit']) expect(s[id]!.state).toBe('error')
    expect(byId(buildCollection({ ...base, sentry: null, arrivals: [] })).sentry_kinds!.state).toBe('error')
  })
})

describe('sentryLink', () => {
  it('connected = slug and token on the app or its organization; live = an import in the last day', () => {
    const link = sentryLink({
      projects: [
        { id: P, organization_id: ORG },
        { id: Q, organization_id: null },
        { id: 'r', organization_id: null },
      ],
      settings: [
        { project_id: P, sentry_auth_token_ref: 'vault:x', sentry_auto_import_last_at: hoursAgo(1) },
        { project_id: Q, sentry_org_slug: 'acme', sentry_auto_import_last_at: new Date(NOW - SENTRY_IMPORT_FRESH_MS - 1).toISOString() },
      ],
      orgs: [{ organization_id: ORG, sentry_org_slug: 'acme' }],
      now: NOW,
    })
    // P: token on the app, slug from the org. Q: slug only. r: nothing.
    expect(link).toEqual({ connected: 1, live: 1 })
  })
})

describe('readSignalHistory', () => {
  const sessions = [
    { id: 's1', project_id: P, started_at: hoursAgo(5), is_bot: false, rage_clicks: 0 },
    { id: 's2', project_id: P, started_at: hoursAgo(5), is_bot: false, rage_clicks: 2 },
    { id: 's3', project_id: P, started_at: hoursAgo(5), is_bot: false, rage_clicks: null },
    { id: 's4', project_id: P, started_at: hoursAgo(5), is_bot: true, rage_clicks: 9 },
    { id: 's5', project_id: P, started_at: hoursAgo(24 * 8), is_bot: false, rage_clicks: 9 },
  ]
  const group = {
    project_id: P,
    project_name: 'glot.it',
    kind: 'behaviour',
    group_key: 'g:1',
    lead_id: 'r1',
    headline: 'Play button may not respond during practice',
    hours: ['2026-11-25T10:00:00+00:00', '2026-11-29T19:00:00+00:00'],
    utc_days: '2',
    arrivals: '5',
    on_list: '0',
    expired: '1',
    dismissed: '2',
    cleared: '2',
    promoted: '0',
    first_at: '2026-11-25T10:12:00+00:00',
    last_at: '2026-11-29T19:23:06.135+00:00',
  }

  it("review r8 #13: Signals' week is Home's and Judge N2's (UTC midnight, today included), from one reader", async () => {
    const now = Date.parse('2026-12-11T00:25:00Z')
    // The walk ran at 00:25 UTC: the last 168 hours reach back to 4 Dec, this week starts 5 Dec 00:00.
    const edge = [
      { id: 'e1', project_id: P, started_at: '2026-12-04T06:00:00Z', is_bot: false, rage_clicks: 0 },
      { id: 'e2', project_id: P, started_at: '2026-12-05T00:00:00Z', is_bot: false, rage_clicks: 0 },
      { id: 'e3', project_id: P, started_at: '2026-12-10T23:00:00Z', is_bot: false, rage_clicks: null },
    ]
    const db = makeFakeDb({ end_user_sessions: edge, projects: [{ id: P, organization_id: null }], project_settings: [] }, { rpc: () => [] })
    const h = await readSignalHistory(db as never, [P], now)
    expect(byId(h.collection).sdk_rage).toMatchObject({ sessions: 2, counted: 1 })
    const ph = await loadPromiseHealthInputs(makeFakeDb({ end_user_sessions: edge }) as never, P, new Date(now))
    expect(ph.rageSessions).toMatchObject({ sessions: 1, allSessions: 2 })
  })

  it('reads every part, and the RPCs get the 30-day window', async () => {
    const db = makeFakeDb(
      { end_user_sessions: sessions, projects: [{ id: P, organization_id: null }], project_settings: [] },
      { rpc: (fn) => (fn === 'signal_sources' ? [arrival('arrivals:behaviour', 5)] : fn === 'signal_persistence' ? [group] : null) },
    )
    const h = await readSignalHistory(db as never, [P], NOW)
    expect(byId(h.collection).sdk_rage).toMatchObject({ state: 'found', sessions: 3, counted: 2, found: 2 })
    expect(byId(h.collection).sentry_behaviour).toMatchObject({ state: 'found', found: 5 })
    expect(h.persistence).toMatchObject({ windowDays: 30, truncated: false })
    expect(h.persistence!.groups[0]).toMatchObject({ projectName: 'glot.it', utcDays: 2, arrivals: 5, expired: 1, dismissed: 2, cleared: 2, onList: 0 })
    expect(h.persistence!.groups[0]!.hours).toEqual(['2026-11-25T10:00:00.000Z', '2026-11-29T19:00:00.000Z'])
    const since = new Date(NOW - 30 * 86_400_000).toISOString()
    expect(db.rpcCalls).toEqual(
      expect.arrayContaining([
        { fn: 'signal_sources', args: { p_project_ids: [P], p_since: since } },
        { fn: 'signal_persistence', args: { p_project_ids: [P], p_since: since, p_limit: PERSISTENCE_LIMIT } },
      ]),
    )
  })

  it('before the migration is applied (PGRST202) the sums are unreadable, never "none"; the session counts still read', async () => {
    const db = makeFakeDb({ end_user_sessions: sessions, projects: [], project_settings: [] }, { rpcError: () => ({ code: 'PGRST202', message: 'not found' }) })
    const h = await readSignalHistory(db as never, [P], NOW)
    expect(h.persistence).toBeNull()
    expect(byId(h.collection).code_audit!.state).toBe('error')
    expect(byId(h.collection).sdk_rage!.state).toBe('found')
  })

  it('a failed session read is an error for rage clicks only', async () => {
    const db = makeFakeDb({ end_user_sessions: sessions }, { failRead: (t) => (t === 'end_user_sessions' ? 'boom' : null), rpc: () => [] })
    const h = await readSignalHistory(db as never, [P], NOW)
    expect(byId(h.collection).sdk_rage!.state).toBe('error')
    expect(h.persistence).toEqual({ windowDays: 30, groups: [], truncated: false })
  })

  it('reads a group row as numbers', () => {
    expect(persistenceGroupOf({ ...group, project_name: null })).toMatchObject({ projectName: null, promoted: 0, firstAt: '2026-11-25T10:12:00.000Z' })
  })
})

describe('the SQL (migration 20261216201000)', () => {
  it('is byte-identical in the Helm chart', () => {
    expect(helm).toBe(migration)
  })

  it('both functions are service-role only', () => {
    for (const fn of ['signal_persistence(uuid[], timestamptz, integer)', 'signal_sources(uuid[], timestamptz)']) {
      expect(migration).toContain(`revoke all on function public.${fn} from anon, authenticated;`)
      expect(migration).toContain(`grant execute on function public.${fn} to service_role;`)
    }
  })

  it('counts a guess by the same rule as the lane column and report-signal.ts, promoted or fixed since included', () => {
    const behaviour = "r.description ~* '^(rage|dead) (click|tap)([^a-z]|$)'"
    expect(signalsMigration).toContain("description ~* '^(rage|dead) (click|tap)([^a-z]|$)'")
    expect(migration.split(behaviour).length - 1).toBe(2)
    expect(migration).not.toMatch(/where[^;]*r\.lane = 'signal'/)
  })

  it('groups as the Signals tab does: the report group, else the headline in the same app', () => {
    expect(migration).toContain("when s.report_group_id is not null then 'g:' || s.report_group_id::text")
    expect(migration).toContain("else 't:' || lower(regexp_replace(coalesce(s.head, 'Untitled'), '\\s+', ' ', 'g'))")
    expect(migration).toContain('group by k.project_id, k.kind, k.gkey')
  })

  it('tells expiry from a dismissal: expiry is signal_expired_at, the clean-up is not a person', () => {
    expect(migration).toContain('count(*) filter (where k.signal_expired_at is not null)')
    // Same split as signal_trail (20261202110000): only Mushi Mushi's clean-up leaves the dismissed bucket.
    expect(migration).toContain(
      "and not (coalesce(k.closed_via, '') = 'automatic' or coalesce(k.closed_reason, '') in ('duplicate', 'deferred_over_cap'))",
    )
    expect(migration).not.toContain("not in ('automatic', 'expiry', 'agent')")
    expect(migration).toContain("(k.closed_via = 'automatic' or k.closed_reason in ('duplicate', 'deferred_over_cap'))")
    // The daily expiry only stamps the column; it never sets a status (20261130200000).
    expect(signalsMigration).toMatch(/set signal_expired_at = now\(\)\s+where id in/)
  })

  it('is served on the Signals tab read, each part on its own', () => {
    expect(route).toContain('readSignalHistory(db as never, scope.ids)')
    expect(route).toContain('trailError: Boolean(trail.error)')
  })
})
