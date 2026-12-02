/**
 * FILE: key-write-freshness.test.ts
 * PURPOSE: A revoked or narrowed key stops writing within 2 seconds (ADR 0088).
 *          A route that needs a write scope (merge, dispatch, mcp:write, a
 *          worker) reads the key row at most WRITE_KEY_MAX_AGE_MS old; reads
 *          keep the 30-second cache. A key seen revoked is dropped from the
 *          cache, so reads on that worker see it too.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ROW = {
  id: 'key-1',
  key_prefix: 'mushi_abc123',
  project_id: 'proj-1',
  is_org_scoped: false,
  allowed_project_ids: null,
  is_active: true,
  scopes: ['mcp:read', 'mcp:write', 'fixes:merge'],
  owner_user_id: 'user-1',
  last_seen_origin: null,
  browser_seen_at: null,
  projects: { name: 'App' },
}

const state = vi.hoisted(() => ({
  reply: { data: null as unknown, error: null as unknown },
  keyReads: 0,
}))

function chain(table: string) {
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'is', 'in', 'or', 'order', 'limit', 'update', 'gte', 'lt']) q[m] = () => q
  const settle = () => {
    if (table === 'project_api_keys') state.keyReads++
    return Promise.resolve(table === 'project_api_keys' ? state.reply : { data: null, error: null })
  }
  q.single = settle
  q.maybeSingle = settle
  q.then = (r: (v: unknown) => void) => r({ data: null, error: null })
  return q
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t), rpc: () => Promise.resolve({ data: null, error: null }) }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let auth: typeof import('../../supabase/functions/_shared/auth.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  auth = await import('../../supabase/functions/_shared/auth.ts')
})

let keyN = 0
let key = ''
beforeEach(() => {
  // A fresh key per test, so the module's cache starts empty for it.
  key = `mushi_fresh_${++keyN}_${Date.now()}`
  state.reply = { data: ROW, error: null }
  state.keyReads = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-02T00:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

function ctx() {
  const vars: Record<string, unknown> = {}
  const headers: Record<string, string> = { 'x-mushi-api-key': key }
  return {
    get: (k: string) => vars[k],
    set: (k: string, v: unknown) => { vars[k] = v },
    req: { header: (k: string) => headers[k.toLowerCase()], query: () => undefined, path: '/v1/admin/fixes/x/merge', method: 'POST', url: 'https://x/v1/admin/fixes/x/merge' },
    json: (body: unknown, status = 200) => ({ body, status }),
  }
}

type Res = { status: number; body: { error: { code: string } } } | undefined

async function callWith(scope: Parameters<typeof auth.adminOrApiKey>[0]['scope']): Promise<Res> {
  const mw = auth.adminOrApiKey({ scope })
  return (await mw(ctx() as never, async () => {})) as unknown as Res
}

describe('key rows for write scopes are at most 2 s old (ADR 0088)', () => {
  it('names the write scopes', () => {
    expect(auth.WRITE_KEY_MAX_AGE_MS).toBeLessThanOrEqual(2_000)
    for (const s of ['mcp:write', 'fixes:merge', 'fixes:dispatch', 'worker:run', 'ops:write']) {
      expect(auth.needsFreshKeyRow([s])).toBe(true)
    }
    expect(auth.needsFreshKeyRow(['mcp:read'])).toBe(false)
  })

  it('a write call re-reads the key after 2 s; a read call keeps the cached row', async () => {
    await callWith('mcp:read')
    expect(state.keyReads).toBe(1)
    vi.setSystemTime(new Date('2026-12-02T00:00:01Z'))
    await callWith('fixes:merge')
    expect(state.keyReads).toBe(1) // 1 s old: still fresh enough
    vi.setSystemTime(new Date('2026-12-02T00:00:02.500Z'))
    await callWith('mcp:read')
    expect(state.keyReads).toBe(1) // reads keep the 30 s cache
    await callWith('fixes:merge')
    expect(state.keyReads).toBe(2) // 2.5 s old: read again for a write
  })

  it('a key revoked 2 s ago cannot write, and reads on the same worker see the revoke too', async () => {
    expect((await callWith('mcp:write'))?.status ?? 200).not.toBe(401)
    state.reply = { data: null, error: { code: 'PGRST116', message: 'no rows' } }
    vi.setSystemTime(new Date('2026-12-02T00:00:02.100Z'))
    const write = await callWith('mcp:write')
    expect(write?.status).toBe(401)
    expect(write?.body.error.code).toBe('INVALID_API_KEY')
    const read = await callWith('mcp:read')
    expect(read?.status).toBe(401)
  })

  it('a key without fixes:merge is told where an owner turns it on', () => {
    const msg = auth.insufficientScopeMessage(['mcp:read', 'mcp:write'], ['fixes:merge'])
    expect(msg).toContain('mcp:write does not include')
    expect(msg).toContain('Can ask to merge')
    expect(msg).not.toContain('--allow-merge')
  })
})
