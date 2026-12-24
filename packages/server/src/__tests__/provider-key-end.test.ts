/**
 * FILE: provider-key-end.test.ts
 * PURPOSE: The saved provider keys Home warns about (_shared/provider-key-end.ts): from 7 days
 *          before their end date and after it, one entry for a key saved in several apps, and only
 *          apps the reader can open are named.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.stubGlobal('Deno', { env: { get: () => undefined } })

let readEndingProviderKeys: typeof import('../../supabase/functions/_shared/provider-key-end.ts')['readEndingProviderKeys']
beforeAll(async () => {
  ;({ readEndingProviderKeys } = await import('../../supabase/functions/_shared/provider-key-end.ts'))
})

const NOW = new Date('2027-01-20T12:00:00Z')
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString()
const app = (n: number) => `1000000${n}-0000-4000-8000-000000000000`
const ORG = 'a0000000-0000-4000-8000-000000000000'
const NAMES = ['Cheezu', 'glot.it', 'Kenji', 'Mushi', 'Solo Boss', 'yen-yen', 'Other team']

type Row = Record<string, unknown>
let n = 0
const key = (over: Row = {}): Row => ({
  id: `k${++n}`, project_id: app(0), organization_id: null, owner_user_id: null, provider_slug: 'supabase', key_hint: 'abcd', vault_secret_id: `secret-${n}`,
  status: 'active', test_status: 'ok', cooldown_until: null, created_at: days(-60), expires_at: days(6), ...over,
})

async function read(keys: Row[], opts: { role?: string; reachable?: string[]; fail?: string } = {}) {
  const db = makeFakeDb({ byok_keys: keys, projects: NAMES.map((name, i) => ({ id: app(i), name })) } as never, { failRead: (t) => (t === opts.fail ? 'down' : null) })
  return await readEndingProviderKeys(db as never, { id: app(0), name: NAMES[0]!, organization_id: ORG }, { id: 'u1', role: opts.role ?? 'owner' }, NOW, async () => opts.reachable ?? NAMES.slice(0, 6).map((_, i) => app(i)))
}

describe('readEndingProviderKeys', () => {
  it('says nothing at 8 days, warns at 6 days and on the day itself, and says ended after the moment', async () => {
    expect(await read([key({ expires_at: days(8) })])).toEqual([])
    expect(await read([key({ expires_at: null })])).toEqual([])
    expect(await read([key({ id: 'six' })])).toEqual([{ id: 'six', provider: 'Supabase', apps: ['Cheezu'], shared: false, endsAt: days(6), ended: false }])
    expect(await read([key({ expires_at: '2027-01-20T23:59:59Z' })])).toMatchObject([{ ended: false }])
    expect(await read([key({ expires_at: NOW.toISOString() })])).toMatchObject([{ ended: true }])
    expect(await read([key({ expires_at: days(-3), status: 'auth_failed', test_status: 'error_auth' })])).toMatchObject([{ ended: true }])
  })

  it('names six apps in one entry when each holds its own copy of the key, and the earliest date', async () => {
    const copies = NAMES.slice(0, 6).map((_, i) => key({ project_id: app(i), ...(i === 3 ? { expires_at: days(5) } : {}) }))
    const found = await read(copies)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ apps: ['Cheezu', 'glot.it', 'Kenji', 'Mushi', 'Solo Boss', 'yen-yen'], endsAt: days(5) })
  })

  it('never names an app the reader cannot open, nor counts it', async () => {
    expect(await read([key(), key({ project_id: app(6) })])).toMatchObject([{ apps: ['Cheezu'] }])
  })

  it('counts a copy saved without a date, and leaves out another provider, another key, a copy that is off and one with a later date', async () => {
    const found = await read([
      key(),
      key({ project_id: app(1), provider_slug: 'openai' }),
      key({ project_id: app(2), key_hint: 'zzzz' }),
      key({ project_id: app(3), status: 'disabled' }),
      key({ project_id: app(4), expires_at: days(90) }),
      key({ project_id: app(5), expires_at: null }),
    ])
    expect(found).toMatchObject([{ apps: ['Cheezu', 'yen-yen'], endsAt: days(6) }])
  })

  it('two keys without a hint are never taken for one', async () => {
    expect(await read([key({ key_hint: null }), key({ key_hint: null })])).toHaveLength(2)
  })

  it('is quiet for a key someone turned off and while another key of the provider carries on', async () => {
    expect(await read([key({ status: 'disabled' })])).toEqual([])
    expect(await read([key(), key({ key_hint: 'new1', expires_at: null })])).toEqual([])
    // Another key that ends as well, or that the provider refuses, does not carry on.
    expect(await read([key(), key({ key_hint: 'new1', expires_at: days(5) })])).toHaveLength(2)
    expect(await read([key(), key({ key_hint: 'new1', expires_at: null, status: 'auth_failed', test_status: 'error_auth' })])).toHaveLength(1)
  })

  it('puts the key that ends first on top', async () => {
    const found = await read([key({ id: 'late' }), key({ id: 'early', provider_slug: 'openai', expires_at: days(1) })])
    expect(found.map((k) => k.id)).toEqual(['early', 'late'])
  })

  it('includes the workspace\'s shared key and the reader\'s own key for all apps, not another person\'s', async () => {
    const shared = { project_id: null, provider_slug: 'cursor' }
    expect(await read([key({ ...shared, organization_id: ORG })])).toMatchObject([{ provider: 'Cursor', shared: true, apps: [] }])
    expect(await read([key({ ...shared, owner_user_id: 'u1' })])).toMatchObject([{ shared: true }])
    expect(await read([key({ ...shared, owner_user_id: 'u2' })])).toEqual([])
    expect(await read([key({ ...shared, organization_id: 'b0000000-0000-4000-8000-000000000000' })])).toEqual([])
  })

  it('asks only for owners and admins, who can replace a key', async () => {
    expect(await read([key()], { role: 'admin' })).toHaveLength(1)
    expect(await read([key()], { role: 'member' })).toEqual([])
    expect(await read([key()], { role: 'viewer' })).toEqual([])
  })

  it('throws on a failed read, so Home can say that its list may be incomplete', async () => {
    await expect(read([key()], { fail: 'byok_keys' })).rejects.toThrow(/byok_keys/)
  })
})
