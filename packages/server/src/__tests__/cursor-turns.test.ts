/**
 * FILE: packages/server/src/__tests__/cursor-turns.test.ts
 * PURPOSE: "Take turns between these accounts" (ADR 0109, amendment
 *          2026-12-07): who may tick an account, through the real route. The
 *          pick itself is tested in agent-adapters.test.ts.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'
const OWNER = 'aaaaaaaa-0000-4000-8000-00000000000a'
const MEMBER = 'cccccccc-0000-4000-8000-00000000000c'
const K = (n: number) => `2000000${n}-0000-4000-8000-000000000000`
const key = (n: number, organization_id = ORG) => ({
  id: K(n), provider_slug: 'cursor', label: `Account ${n}`, status: 'active', test_status: 'ok', cooldown_until: null, exhausted_until: null,
  project_id: null, organization_id, owner_user_id: null, vault_secret_id: `v${n}`, usage_reading: null, usage_cap_first: null, usage_cap_other: null, repo_reach: null,
})

let routes: typeof import('../../supabase/functions/api/routes/cursor-turns.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  routes = await import('../../supabase/functions/api/routes/cursor-turns.ts')
})

function setup(opts: { saved?: string[]; notMine?: string[]; user?: string; auditFails?: boolean } = {}) {
  const db = makeFakeDb({
    projects: [{ id: PROJECT, organization_id: ORG, owner_id: OWNER }],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner' }, { organization_id: ORG, user_id: MEMBER, role: 'member' }],
    project_members: [],
    project_settings: [{ project_id: PROJECT, cursor_turn_key_ids: opts.saved ?? null }],
    byok_keys: [key(1), key(2), key(3), key(9, '5000000b-0000-4000-8000-000000000000')],
  })
  const audits: unknown[] = []
  const app = new Hono()
  app.use('*', async (c, next) => { c.set('userId' as never, (opts.user ?? OWNER) as never); c.set('authMethod' as never, 'jwt' as never); await next() })
  routes.registerCursorTurnsRoutes(app as never, {
    getServiceClient: (() => db) as never,
    keyDenied: async (c, _db, _p, id) => (opts.notMine?.includes(id) ? c.json({ ok: false, error: { code: 'SHARED_KEY_ADMIN_ONLY' } }, 403) : null),
    requireAudit: (async (c: { json: (b: unknown, s: number) => Response }, _db: unknown, e: { metadata: unknown }) => {
      if (opts.auditFails) return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE' } }, 503)
      audits.push(e.metadata)
      return null
    }) as never,
  })
  const call = async (body?: unknown) => {
    const res = await app.request(`/v1/admin/projects/${PROJECT}/cursor-turns`, body === undefined ? {} : { method: 'PUT', body: JSON.stringify(body) })
    const json = (await res.json()) as { data?: unknown; error?: { code: string } }
    return { status: res.status, data: json.data, code: json.error?.code }
  }
  return { call, audits, saved: () => db.table('project_settings')[0].cursor_turn_key_ids }
}

describe('cursor-turns', () => {
  it('lists the accounts that serve the app, off by default, and which ones this person may tick', async () => {
    expect((await setup({ notMine: [K(2)] }).call()).data).toEqual({
      can_change: true,
      accounts: [1, 2, 3].map((n) => ({ id: K(n), label: `Account ${n}`, on: false, can_tick: n !== 2 })),
    })
    expect((await setup({ user: MEMBER }).call()).data).toMatchObject({ can_change: false, accounts: [{ can_tick: false }, { can_tick: false }, { can_tick: false }] })
  })

  it('saves two or more, audited, and none turns it off', async () => {
    const t = setup()
    expect((await t.call({ keyIds: [K(1), K(2)] })).status).toBe(200)
    expect(t.saved()).toEqual([K(1), K(2)])
    expect(t.audits).toEqual([{ from: [], to: [K(1), K(2)] }])
    expect((await t.call({ keyIds: [] })).status).toBe(200)
    expect(t.saved()).toBeNull()
  })

  it("refuses to tick a key this person does not manage; one already ticked stays, and can be taken out", async () => {
    const t = setup({ notMine: [K(2)] })
    expect(await t.call({ keyIds: [K(1), K(2)] })).toMatchObject({ status: 403, code: 'SHARED_KEY_ADMIN_ONLY' })
    expect([t.saved(), t.audits]).toEqual([null, []])
    const on = setup({ saved: [K(1), K(2)], notMine: [K(2)] })
    expect((await on.call({ keyIds: [K(1), K(2), K(3)] })).status).toBe(200)
    expect((await on.call({ keyIds: [K(1), K(3)] })).status).toBe(200)
  })

  it("refuses a member, one account, another organization's account, and a change it cannot audit", async () => {
    const cases: Array<[Parameters<typeof setup>[0], unknown, number, string]> = [
      [{ user: MEMBER }, { keyIds: [K(1), K(2)] }, 403, 'FORBIDDEN'],
      [{}, { keyIds: [K(1)] }, 400, 'VALIDATION_ERROR'],
      [{}, { keyIds: [K(1), 'x'] }, 400, 'VALIDATION_ERROR'],
      [{}, {}, 400, 'VALIDATION_ERROR'],
      [{}, { keyIds: [K(1), K(9)] }, 400, 'KEY_NOT_IN_PROJECT'],
      [{ auditFails: true }, { keyIds: [K(1), K(2)] }, 503, 'AUDIT_UNAVAILABLE'],
    ]
    for (const [opts, body, status, code] of cases) {
      const t = setup(opts)
      expect(await t.call(body)).toMatchObject({ status, code })
      expect(t.saved()).toBeNull()
    }
  })
})
