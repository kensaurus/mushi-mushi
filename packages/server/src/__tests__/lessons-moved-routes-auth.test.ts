/**
 * FILE: lessons-moved-routes-auth.test.ts
 * PURPOSE: Lessons and clusters left api-more for api-loop (api-more's upload budget, MB-106 batch,
 *          2026-12-07). Callers keep the same URL. Each request here goes through the real forward
 *          (proxyToFunction) into api-loop's real lessons routes and real auth: signed out, a forged
 *          session, someone outside the team, a viewer, an SDK key, an mcp:read key, the owner.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-0000000000e1'
const P = '1000000a-0000-4000-8000-0000000000e1'
const LESSON = '7000000a-0000-4000-8000-0000000000e1'
const USERS = { owner: '3000000a-0000-4000-8000-0000000000e1', viewer: '3000000a-0000-4000-8000-0000000000e2', outsider: '3000000a-0000-4000-8000-0000000000e3' }
const KEYS = { read: 'mushi_lessons_read_0123456789', sdk: 'mushi_lessons_sdk_01234567890' }
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db, getUserClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const FN = resolve(__dirname, '../../supabase/functions')
let proxy: typeof import('../../supabase/functions/_shared/edge-proxy.ts')
const loop = new Hono()

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  proxy = await import('../../supabase/functions/_shared/edge-proxy.ts')
  ;(await import('../../supabase/functions/api/routes/lessons.ts')).registerLessonsRoutes(loop as never)
})

beforeEach(() => {
  const roles: Record<string, string | null> = { [USERS.owner]: 'owner', [USERS.viewer]: 'viewer' }
  const key = (raw: string, scopes: string[]) => ({ id: sha(raw).slice(0, 8), key_hash: sha(raw), is_active: true, scopes, owner_user_id: USERS.owner, project_id: P, is_org_scoped: false, projects: { name: 'App' } })
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: USERS.owner, created_at: '2026-01-01' }],
      organizations: [{ id: ORG, name: 'Team' }],
      organization_members: [
        { organization_id: ORG, user_id: USERS.owner, role: 'owner', created_at: '2026-01-01' },
        { organization_id: ORG, user_id: USERS.viewer, role: 'viewer', created_at: '2026-01-01' },
      ],
      project_api_keys: [key(KEYS.read, ['mcp:read']), key(KEYS.sdk, ['report:write'])],
      lessons: [{ id: LESSON, project_id: P, rule_text: 'Check the button state', severity: 'high', approved_at: '2026-12-02T00:00:00Z', retired_at: null, cluster_id: null, created_at: '2026-12-01T00:00:00Z' }],
    },
    {
      autoId: true,
      rpc: (fn, args) => {
        const role = roles[(args as { p_user_id: string }).p_user_id] ?? null
        if (fn === 'project_access_role') return role
        if (fn === 'project_access_roles') return ((args as { p_project_ids: string[] }).p_project_ids).map((project_id) => ({ project_id, role }))
        if (fn === 'mushi_accessible_project_ids') return role ? [P] : []
        return null
      },
    },
  )
  ;(db as unknown as { auth: unknown }).auth = {
    getClaims: async (token: string) => {
      const sub = USERS[token as keyof typeof USERS]
      return sub ? { data: { claims: { sub, role: 'authenticated', email: 'a@example.test', aal: 'aal2' } }, error: null } : { data: null, error: { message: 'bad token' } }
    },
  }
})

/** The call a client makes to `api`, forwarded to api-loop as api/index.ts does it. */
async function call(method: string, path: string, as: { user?: string; key?: string }, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-mushi-org-id': ORG }
  if (as.user) headers.authorization = `Bearer ${as.user}`
  if (as.key) headers['x-mushi-api-key'] = as.key
  const req = new Request(`https://ref.example.test/functions/v1/api${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
  const fetchImpl = (async (url: string | URL, init: RequestInit) => {
    const u = new URL(String(url))
    expect(u.pathname.startsWith('/functions/v1/api-loop/v1/')).toBe(true)
    return loop.request(u.pathname.slice('/functions/v1/api-loop'.length) + u.search, { ...init, duplex: 'half' } as RequestInit)
  }) as unknown as typeof fetch
  const res = await proxy.proxyToFunction(req, 'api-loop', path.split('?')[0]!, { supabaseUrl: 'https://ref.example.test', fetchImpl })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string }; data?: unknown }
  return { line: `${res.status} ${json.error?.code ?? 'ok'}`, data: json.data }
}
const line = async (...a: Parameters<typeof call>) => (await call(...a)).line

describe('lessons and clusters keep their auth behind the forward to api-loop', () => {
  it('api forwards every lessons path to api-loop and api-loop registers them', () => {
    const api = readFileSync(resolve(FN, 'api/index.ts'), 'utf8')
    const block = api.split("forwardToApiLoop([\n  '/v1/admin/clusters',")[1]?.split(']);')[0] ?? ''
    for (const p of ['/v1/admin/lessons', '/v1/admin/lessons/:id', '/v1/admin/lessons/approve-many', '/v1/sync/lessons']) expect(block).toContain(`'${p}'`)
    expect(readFileSync(resolve(FN, 'api-loop/index.ts'), 'utf8')).toContain('registerLessonsRoutes(app)')
    expect(readFileSync(resolve(FN, 'api-more/index.ts'), 'utf8')).not.toContain('registerLessonsRoutes(app)')
  })

  it('the lesson list: members and an mcp:read key see the app; an outsider sees nothing', async () => {
    const list = '/v1/admin/lessons'
    expect(await line('GET', list, {})).toBe('401 MISSING_AUTH')
    expect(await line('GET', list, { user: 'forged' })).toBe('401 INVALID_TOKEN')
    expect(await line('GET', list, { key: KEYS.sdk })).toBe('403 INSUFFICIENT_SCOPE')
    expect((await call('GET', list, { user: 'outsider' })).data).toEqual([])
    expect(JSON.stringify((await call('GET', list, { key: KEYS.read })).data)).toContain(LESSON)
    expect(JSON.stringify((await call('GET', list, { user: 'owner' })).data)).toContain(LESSON)
  })

  it('editing a lesson: a console session; not a viewer, not an outsider, not a key', async () => {
    const one = `/v1/admin/lessons/${LESSON}`
    const body = { retired: 'not-a-boolean' }
    expect(await line('PATCH', one, {}, body)).toBe('401 MISSING_AUTH')
    expect(await line('PATCH', one, { key: KEYS.read }, body)).toBe('401 MISSING_AUTH')
    expect(await line('PATCH', one, { user: 'outsider' }, body)).toMatch(/^(403|404) /)
    expect(await line('PATCH', one, { user: 'viewer' }, body)).toMatch(/^403 /)
    // Past auth: the handler's own check of the deliberately bad body answers.
    expect(await line('PATCH', one, { user: 'owner' }, body)).toBe('400 VALIDATION_ERROR')
  })

  it("the SDK's lesson sync: an mcp:read key only", async () => {
    expect(await line('GET', '/v1/sync/lessons', {})).toBe('401 MISSING_API_KEY')
    expect(await line('GET', '/v1/sync/lessons', { user: 'owner' })).toBe('401 MISSING_API_KEY')
    expect(await line('GET', '/v1/sync/lessons', { key: KEYS.sdk })).toMatch(/^403 /)
    expect(await line('GET', '/v1/sync/lessons', { key: KEYS.read })).toBe('200 ok')
  })
})
