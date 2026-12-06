/**
 * UW-KEY: after an owner replaced an app's SDK key, the live page kept sending the old one. Every
 * report got 401 INVALID_API_KEY and Home read "Never checked in" / "API key has never been used".
 * The rejected call now stamps the revoked row, and Home says "A revoked key is still in use".
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { latestRevokedSeen, noteRevokedKeyUse, resetRevokedKeyStampsForTests, revokedKeyInUse } from '../../supabase/functions/_shared/revoked-key.ts'
import { sdkSignal } from '../../supabase/functions/_shared/project-home.ts'
import { buildSetupProject } from '../../supabase/functions/api/routes/activation-setup-builder.ts'

const state = vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
  return { writes: [] as Array<{ values: unknown; filters: Array<[string, unknown]> }> }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => {
  function chain() {
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'in', 'or', 'order', 'limit']) q[m] = () => q
    q.single = () => Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'no rows' } })
    q.maybeSingle = q.single
    q.update = (values: unknown) => {
      const w = { values, filters: [] as Array<[string, unknown]> }
      state.writes.push(w)
      const u = { eq: (c: string, v: unknown) => { w.filters.push([c, v]); return u }, then: (r: (v: unknown) => void) => r({ error: null }) }
      return u
    }
    return q
  }
  return { getServiceClient: () => ({ from: () => chain(), rpc: () => Promise.resolve({ data: null, error: null }) }) }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const NOW = Date.parse('2026-12-06T12:00:00Z')
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const MIN = 60_000
const H = 60 * MIN

describe('revokedKeyInUse', () => {
  it('is news only when recent and later than the last check-in with an active key', () => {
    expect(revokedKeyInUse({ revokedSeenAt: iso(3 * MIN), lastSeenAt: null, now: NOW })).toBe(iso(3 * MIN))
    expect(revokedKeyInUse({ revokedSeenAt: iso(3 * MIN), lastSeenAt: iso(10 * MIN), now: NOW })).toBe(iso(3 * MIN))
    // The new key checked in after the old one was last sent: fixed.
    expect(revokedKeyInUse({ revokedSeenAt: iso(10 * MIN), lastSeenAt: iso(3 * MIN), now: NOW })).toBeNull()
    expect(revokedKeyInUse({ revokedSeenAt: iso(25 * H), lastSeenAt: null, now: NOW })).toBeNull()
    expect(revokedKeyInUse({ revokedSeenAt: null, lastSeenAt: null, now: NOW })).toBeNull()
    expect(revokedKeyInUse({ revokedSeenAt: 'not a time', lastSeenAt: null, now: NOW })).toBeNull()
  })

  it('latestRevokedSeen takes the newest row', () => {
    expect(latestRevokedSeen([{ revoked_seen_at: iso(9 * MIN) }, { revoked_seen_at: null }, { revoked_seen_at: iso(2 * MIN) }])).toBe(iso(2 * MIN))
    expect(latestRevokedSeen([])).toBeNull()
  })
})

describe('Home: SDK signal', () => {
  it('says a revoked key is still in use instead of "Never checked in"', () => {
    const s = sdkSignal({ sdkKeys: 1, lastSeenAt: null, revokedSeenAt: iso(3 * MIN), now: new Date(NOW), sdkHref: '/onboarding?tab=sdk' })
    expect(s.headline).toBe('A revoked key is still in use')
    expect(s.light).toBe('bad')
    expect(s.at).toBe(iso(3 * MIN))
    expect(s.detail).not.toMatch(/never|has not called/i)
  })

  it('goes back to the usual line once the new key checks in', () => {
    const s = sdkSignal({ sdkKeys: 1, lastSeenAt: iso(MIN), revokedSeenAt: iso(3 * MIN), now: new Date(NOW), sdkHref: '/onboarding?tab=sdk' })
    expect(s.headline).toBe('Sending')
  })
})

describe('setup checklist diagnostic', () => {
  it('carries the revoked key time on the SDK step', () => {
    const p = buildSetupProject(
      { id: 'p1', name: 'App', slug: 'app', created_at: iso(48 * H) },
      { hasKey: true, hasSdk: false, heartbeat: null, revokedKeySeenAt: new Date(Date.now() - 2 * MIN).toISOString() } as never,
    )
    const step = p.steps.find((s) => s.id === 'sdk_installed') as { diagnostic?: { revoked_key_seen_at: string | null } }
    expect(step.diagnostic?.revoked_key_seen_at).toBeTruthy()
  })
})

describe('noteRevokedKeyUse', () => {
  beforeEach(() => resetRevokedKeyStampsForTests())

  function fakeDb() {
    const writes: Array<{ values: unknown; filters: Array<[string, unknown]> }> = []
    const db = {
      from: (table: string) => {
        expect(table).toBe('project_api_keys')
        return {
          update: (values: unknown) => {
            const w = { values, filters: [] as Array<[string, unknown]> }
            writes.push(w)
            const q = { eq: (c: string, v: unknown) => { w.filters.push([c, v]); return q }, then: (r: (v: unknown) => void) => r({ error: null }) }
            return q
          },
        }
      },
    }
    return { db, writes }
  }

  it('stamps only the revoked row, at most once per key per 5 minutes', async () => {
    const { db, writes } = fakeDb()
    await noteRevokedKeyUse(db as never, 'hash-a', NOW)
    expect(writes).toHaveLength(1)
    expect(writes[0].filters).toEqual([['key_hash', 'hash-a'], ['is_active', false]])
    expect(writes[0].values).toEqual({ revoked_seen_at: new Date(NOW).toISOString() })
    expect(noteRevokedKeyUse(db as never, 'hash-a', NOW + 4 * MIN)).toBeNull()
    await noteRevokedKeyUse(db as never, 'hash-b', NOW + 4 * MIN)
    await noteRevokedKeyUse(db as never, 'hash-a', NOW + 6 * MIN)
    expect(writes).toHaveLength(3)
  })

  it('never throws, even with a client that cannot write', () => {
    expect(noteRevokedKeyUse({ from: () => ({}) } as never, 'hash-c', NOW)).toBeNull()
  })
})

describe('apiKeyAuth', () => {
  let auth: typeof import('../../supabase/functions/_shared/auth.ts')
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
    auth = await import('../../supabase/functions/_shared/auth.ts')
  })

  it('a revoked SDK key is refused with 401 and its row is stamped as still in use', async () => {
    resetRevokedKeyStampsForTests()
    state.writes.length = 0
    const c = {
      get: () => undefined,
      set: () => {},
      req: { header: (k: string) => (k.toLowerCase() === 'x-mushi-api-key' ? 'mushi_revoked_key_123' : undefined), query: () => undefined, path: '/v1/reports', method: 'POST', url: 'https://x/v1/reports' },
      json: (body: unknown, status = 200) => ({ body, status }),
    }
    const res = (await auth.apiKeyAuth(c as never, vi.fn())) as unknown as { status: number; body: { error: { code: string } } }
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('INVALID_API_KEY')
    await new Promise((r) => setTimeout(r, 0))
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0].filters.map(([col]) => col)).toEqual(['key_hash', 'is_active'])
  })
})
