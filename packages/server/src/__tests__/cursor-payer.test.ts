/**
 * FILE: packages/server/src/__tests__/cursor-payer.test.ts
 * PURPOSE: "Who pays" for a Cursor fix (#1417): which saved accounts are
 *          offered, what the browser gets, and that a chosen account is the
 *          one used or the fix does not start.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
const auto = vi.hoisted(() => ({ pick: null as unknown, modelFails: false }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../supabase/functions/_shared/model-router-db.ts')>()
  return { ...real, writerModelAhead: async (...a: Parameters<typeof real.writerModelAhead>) => (auto.modelFails ? Promise.reject(new Error('down')) : real.writerModelAhead(...a)) }
})
vi.mock('../../supabase/functions/_shared/cursor-keys.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cursorKeyForNewWork: async () => auto.pick,
  resolveVaultRef: async (_db: unknown, ref: string | null) => (ref ? `secret-of-${ref.slice('vault://'.length)}` : null),
}))

const { isChosenAccountRefusal, chosenAccountRefusal, parseCursorKeyChoice, payerLabel, payerNameFromRef, payerWasChosen, withPayerLine } = await import('../../supabase/functions/_shared/cursor-payer.ts')
const { listCursorPayers, payerNameFields, resolveChosenCursorKey } = await import('../../supabase/functions/_shared/cursor-payer-db.ts')
const { isCursorKeyLimitError, reportsToRetryAfterKeyLimit } = await import('../../supabase/functions/_shared/spend-down.ts')

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'
const ME = 'aaaaaaaa-0000-4000-8000-00000000000a'
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b'
const REPO = 'https://github.com/acme/shop'
const reading = (used: number) => ({ at: new Date(Date.now() - 60_000).toISOString(), first: used, other: used, total: null, resetAt: null, onDemand: null, firstModels: ['grok-4.7'], plan: null })
const key = (n: number, o: Record<string, unknown> = {}) => ({
  id: `2000000${n}-0000-4000-8000-000000000000`, provider_slug: 'cursor', label: `Account ${n}`, status: 'active', test_status: 'ok', last_error: null,
  cooldown_until: null, exhausted_until: null, project_id: null, organization_id: ORG, owner_user_id: null, vault_secret_id: `v${n}`,
  usage_reading: null, usage_cap_first: null, usage_cap_other: null, repo_reach: null, ...o,
})
const K = (n: number) => key(n).id
const world = (keys: Array<Record<string, unknown>>, settings: Record<string, unknown> = {}) =>
  makeFakeDb({
    projects: [{ id: PROJECT, organization_id: ORG, owner_id: ME }],
    organization_members: [{ organization_id: ORG, user_id: ME, role: 'owner' }, { organization_id: ORG, user_id: OTHER, role: 'owner' }],
    project_members: [],
    project_settings: [{ project_id: PROJECT, autofix_agent: 'cursor_cloud', ...settings }],
    project_repos: [{ id: '3000000a-0000-4000-8000-000000000000', project_id: PROJECT, repo_url: REPO, is_primary: true }],
    byok_keys: keys,
  })
const Q = { repoUrl: REPO, model: null, viewerId: ME }
const problems = async (keys: Array<Record<string, unknown>>, q: Partial<typeof Q> | { model: string } = {}) =>
  Object.fromEntries((await listCursorPayers(world(keys) as never, PROJECT, { ...Q, ...q })).map((p) => [p.id, p.problem]))

describe('which accounts can pay', () => {
  it('leaves out one that fails its check, is used up, cannot reach the repo, or belongs to another organization', async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString()
    const at = new Date().toISOString()
    const got = await problems([
      key(1),
      key(2, { status: 'auth_failed', test_status: 'error_auth' }),
      key(3, { exhausted_until: later }),
      key(4, { repo_reach: { checkedAt: at, at, repos: ['acme/other'] } }),
      key(5, { organization_id: '5000000b-0000-4000-8000-000000000000' }),
    ])
    expect(got[K(1)]).toBeNull()
    expect(got[K(2)]).toMatch(/does not work/)
    expect(got[K(3)]).toMatch(/out of usage/)
    expect(got[K(4)]).toMatch(/can't reach/)
    expect(got).not.toHaveProperty(K(5))
  })

  it('respects the cap saved for the pool the fix bills', async () => {
    const capped = key(1, { usage_reading: { ...reading(70), first: 10 }, usage_cap_other: 60 })
    expect((await problems([capped], { model: 'grok-4.7' }))[K(1)]).toBeNull()
    expect((await problems([capped], { model: 'claude-opus-5-5' }))[K(1)]).toMatch(/usage cap/)
  })

  // 2026-12-16: six asks were billed to a key at 98.2 of its saved 97. The other pool had room, but
  // Cursor bills the Cursor pool until it is used up, so they took it to 99.9.
  it("holds a chosen account to its saved Cursor-pool cap until that pool is used up, though the other pool has room", async () => {
    const past = (first: number, cap: number | null) => key(1, { usage_reading: { ...reading(51), first }, usage_cap_first: cap, usage_cap_other: 98 })
    expect((await problems([past(98.2, 97)], { model: 'grok-4.7' }))[K(1)]).toMatch(/usage cap/)
    expect((await problems([past(96.9, 97)], { model: 'grok-4.7' }))[K(1)]).toBeNull()
    // Used up, Cursor bills the other pool; a model of the other pool never was the question; no saved cap, as before.
    expect((await problems([past(100, 97)], { model: 'grok-4.7' }))[K(1)]).toBeNull()
    expect((await problems([past(98.2, 97)], { model: 'claude-opus-5-5' }))[K(1)]).toBeNull()
    expect((await problems([past(98.2, null)], { model: 'grok-4.7' }))[K(1)]).toBeNull()
  })

  it('a failed read is an error, never an empty list', async () => {
    const db = world([key(1)])
    const broken = { ...(db as object), from: (t: string) => (t === 'byok_keys' ? { select: () => ({ eq: () => ({ or: async () => ({ data: null, error: { message: 'down' } }) }), limit: async () => ({ data: [], error: null }) }) } : (db as { from: (t: string) => unknown }).from(t)) }
    await expect(listCursorPayers(broken as never, PROJECT, Q)).rejects.toThrow(/read failed/)
    await expect(resolveChosenCursorKey(broken as never, PROJECT, K(1), Q)).resolves.toMatchObject({ ok: false })
  })
})

describe('a chosen account', () => {
  it('is the one used, even when another has more left', async () => {
    const db = world([key(1, { usage_reading: reading(5) }), key(2, { usage_reading: reading(90) })])
    expect(await resolveChosenCursorKey(db as never, PROJECT, K(2), Q)).toMatchObject({ ok: true, key: { keyId: K(2), key: 'secret-of-v2' } })
  })

  it('is refused with a reason, never swapped', async () => {
    const db = world([key(1), key(2, { exhausted_until: new Date(Date.now() + 3_600_000).toISOString() })])
    expect(await resolveChosenCursorKey(db as never, PROJECT, K(2), Q)).toEqual({ ok: false, message: "Account 2 can't pay: it is out of usage." })
    expect(await resolveChosenCursorKey(db as never, PROJECT, K(9), Q)).toMatchObject({ ok: false })
  })

  it("a universal key's label never reaches the fix's error text, which the whole team reads", async () => {
    const mine = { organization_id: null, owner_user_id: ME, label: 'private-handle' }
    expect(await resolveChosenCursorKey(world([key(1, mine)]) as never, PROJECT, K(1), { repoUrl: REPO, model: null, modelBy: 'app' })).toMatchObject({ ok: true, key: { label: 'The chosen account' } })
    expect(await resolveChosenCursorKey(world([key(1, { ...mine, status: 'auth_failed' })]) as never, PROJECT, K(1), { repoUrl: REPO, model: null, modelBy: 'app' })).toEqual({ ok: false, message: "The chosen account can't pay: its key does not work right now." })
  })

  it("can be the app's Integrations key, which pays itself or refuses", async () => {
    const withRef = makeFakeDb({ project_settings: [{ project_id: PROJECT, cursor_api_key_ref: 'vault://old' }] })
    expect(await resolveChosenCursorKey(withRef as never, PROJECT, 'integrations', Q)).toEqual({ ok: true, key: { key: 'secret-of-old', keyId: null, source: 'legacy', label: "This app's Cursor connection" } })
    const without = makeFakeDb({ project_settings: [{ project_id: PROJECT, cursor_api_key_ref: null }] })
    expect(await resolveChosenCursorKey(without as never, PROJECT, 'integrations', Q)).toEqual({ ok: false, message: "This app's Cursor connection has no key any more." })
    expect(payerNameFromRef({ key_id: null, key_source: 'legacy' }, null)).toBe("This app's Cursor connection")
  })

  it('that runs out is never sent again on another key by spend-down', () => {
    const refusal = chosenAccountRefusal('Account 2 is out of usage.')
    expect(isChosenAccountRefusal(refusal)).toBe(true)
    expect(isCursorKeyLimitError(refusal)).toBe(false)
    const attempt = { report_id: 'r', failure_category: 'cursor_api_error', error: "You've hit your usage limit", created_at: '2026-12-07T00:00:00Z' }
    const now = new Date('2026-12-07T01:00:00Z')
    expect([...reportsToRetryAfterKeyLimit([attempt], now)]).toEqual(['r'])
    expect([...reportsToRetryAfterKeyLimit([{ ...attempt, external_agent_ref: { key_chosen: true } }], now)]).toEqual([])
    expect(payerWasChosen({ key_id: 'x' })).toBe(false)
  })

  it('field: a key id, or left out', () => {
    for (const none of [undefined, null, '', 'auto']) expect(parseCursorKeyChoice(none)).toEqual({ ok: true, id: null })
    expect(parseCursorKeyChoice('integrations')).toEqual({ ok: true, id: 'integrations' })
    expect(parseCursorKeyChoice(K(1))).toEqual({ ok: true, id: K(1) })
    for (const bad of ['crsr_x', 7, {}]) expect(parseCursorKeyChoice(bad).ok).toBe(false)
  })
})

describe('names', () => {
  it('the connection test filters the label too', async () => {
    const { describeCursorKey } = await import('../../supabase/functions/_shared/cursor-keys.ts')
    expect(describeCursorKey({ source: 'pool', keyId: 'k', label: 'someone@example.com' })).toBe('the Cursor key "Cursor account"')
  })

  it('filters emails and keys out of a label', () => {
    expect(payerLabel(' Team  key ')).toBe('Team key')
    for (const bad of ['someone@example.com', 'Work (someone@example.co.jp)', 'crsr_abc123', 'sk-abc123', '', null]) expect(payerLabel(bad)).toBe('Cursor account')
  })

  it("stores a filtered label, and for a universal key only whose it is", async () => {
    const db = world([key(1, { label: 'someone@example.com' }), key(2), key(3, { organization_id: null, owner_user_id: OTHER, label: 'private-handle' })])
    expect(await payerNameFields(db as never, K(1))).toEqual({ key_label: 'Cursor account' })
    expect(await payerNameFields(db as never, K(2))).toEqual({ key_label: 'Account 2' })
    const ref = await payerNameFields(db as never, K(3))
    expect(ref).toEqual({ key_owner: OTHER })
    expect(payerNameFromRef(ref, ME)).toBe("A teammate's account")
    expect(payerNameFromRef(ref, null)).toBe("A teammate's account")
    expect(payerNameFromRef(ref, OTHER)).toBe('Your own account')
    expect(await payerNameFields(db as never, null)).toEqual({})
  })

  it('the PR line is added once, and a label can neither mention nor link', () => {
    const once = withPayerLine('Fixes the cart.', '@octocat #12 `x`')
    expect(once).toBe("Fixes the cart.\n\n<!-- mushi:payer -->\nCursor account that paid: `@octocat #12 'x'`\n<!-- /mushi:payer -->")
    expect(withPayerLine(once, 'Team').match(/mushi:payer -->/g)).toHaveLength(2)
  })
})

describe('GET /v1/admin/projects/:id/cursor-payers', () => {
  let routes: typeof import('../../supabase/functions/api/routes/cursor-payers.ts')
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    routes = await import('../../supabase/functions/api/routes/cursor-payers.ts')
  })
  const get = async (db: unknown, query = '') => {
    const app = new Hono()
    app.use('*', async (c, next) => { c.set('userId' as never, ME as never); c.set('authMethod' as never, 'jwt' as never); await next() })
    routes.registerCursorPayerRoutes(app as never, { getServiceClient: (() => db) as never })
    const res = await app.request(`/v1/admin/projects/${PROJECT}/cursor-payers${query}`)
    return { status: res.status, body: (await res.json()) as { data: { cursor: boolean; accounts: Array<Record<string, unknown>>; auto: boolean; note: string | null } } }
  }

  it('sends id, label and percent left, and nothing else about an account', async () => {
    auto.pick = { key: 'crsr_never', keyId: K(1), source: 'pool' }
    const { body } = await get(world([key(1, { usage_reading: reading(30), last_error: 'raw provider text' }), key(2, { status: 'auth_failed', test_status: 'error_auth' }), key(3, { organization_id: null, owner_user_id: OTHER, label: 'private-handle' })]))
    expect(body.data).toEqual({ cursor: true, accounts: [{ id: K(1), label: 'Account 1', remaining: 70 }, { id: K(3), label: "A teammate's account", remaining: null }], auto: true, note: null, pick: { id: K(1), label: 'Account 1', remaining: 70 }, model: null, modelBy: 'app' })
  })

  it('a model that cannot be read costs a sentence, never the choice of an account', async () => {
    auto.pick = { key: 'crsr_never', keyId: K(1), source: 'pool' }
    auto.modelFails = true
    const { status, body } = await get(world([key(1)])).finally(() => { auto.modelFails = false })
    expect(status).toBe(200)
    expect(body.data).toMatchObject({ cursor: true, auto: true, accounts: [{ id: K(1) }], model: null })
    expect(body.data).not.toHaveProperty('modelBy')
  })

  it('says why there is no account to choose, and whether Mushi can still start the fix', async () => {
    auto.pick = null
    expect((await get(world([]))).body.data).toMatchObject({ accounts: [], auto: false, note: expect.stringMatching(/No Cursor account is saved/) })
    expect((await get(world([key(1, { status: 'auth_failed', test_status: 'error_auth' })]))).body.data).toMatchObject({ auto: false, note: 'No Cursor account can pay for this fix. Account 1: its key does not work right now.' })
    auto.pick = { key: 'x', keyId: null, source: 'legacy' }
    expect((await get(world([], { cursor_api_key_ref: 'vault://old' }))).body.data).toEqual({ cursor: true, auto: true, note: null, accounts: [{ id: 'integrations', label: "This app's Cursor connection", remaining: null }], pick: { id: 'integrations', label: "This app's Cursor connection", remaining: null }, model: null, modelBy: 'app' })
  })

  it("has nothing to choose when the app's fixes do not run on Cursor, unless this run does", async () => {
    auto.pick = { key: 'x', keyId: K(1), source: 'pool' }
    const db = world([key(1)], { autofix_agent: 'claude_code' })
    expect((await get(db)).body.data.cursor).toBe(false)
    expect((await get(db, '?agent=cursor_cloud')).body.data).toMatchObject({ cursor: true, accounts: [{ id: K(1) }] })
  })
})

describe('what the key list sends', () => {
  it("GET /v1/admin/byok/keys never selects last_error: it is the provider's raw text, and project API keys can call the route", () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/byok-keys.ts'), 'utf8')
    const at = src.indexOf("app.get('/v1/admin/byok/keys', adminOrApiKey()")
    expect(at).toBeGreaterThan(0)
    const route = src.slice(at, src.indexOf('  app.', at + 10))
    expect(route).toContain(".from('byok_keys')")
    expect(route).not.toContain('last_error')
  })
})
