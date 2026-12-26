/**
 * Route-level checks for the two key-safety bugs (console group E):
 *
 *  - QA bug 31: POST /v1/admin/projects/:id/keys/rotate revoked EVERY active
 *    key on the project and minted one report:write key. A named key
 *    (`keyId` / `key_id` / `key_prefix`) now keeps its scopes and label and
 *    only that row is revoked, after the replacement exists. An empty body
 *    keeps the legacy rotate-everything call the auth manifest advertises.
 *  - QA bug 30: POST /v1/admin/projects/:id/sync-ci-secrets revoked the live
 *    ci-auto key before writing GitHub. Now a failed GitHub write leaves it
 *    active, and only a successful write of the key secret revokes it.
 *
 * Driven on a fake app with a recording fake DB.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_ACTIONS_WRITE, refusedCall, response, SECONDARY_LIMIT } from './__stubs__/github-answers.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({
  log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), child: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) },
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/idempotency.ts', () => ({
  withIdempotency: (_c: unknown, fn: () => unknown) => fn(),
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (_c: unknown, e: { message: string }) => ({ body: { ok: false, error: e }, status: 500 }),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  resolveProjectGithubToken: async () => 'gh-token',
  parseGithubRepoUrl: (u: string | null) => {
    const m = u ? /github\.com\/([^/]+)\/([^/]+)/.exec(u) : null
    return m ? { owner: m[1], repo: m[2] } : null
  },
}))
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({
  // 'forbidden': every GitHub call is refused, as for a GitHub App without Secrets: write.
  ghFetch: async () => {
    if (gh.mode === 'forbidden') throw refusedCall(NO_ACTIONS_WRITE, 'actions/secrets/public-key', 'GET')
    if (gh.mode === 'limited') throw refusedCall(SECONDARY_LIMIT, 'actions/secrets/public-key', 'GET')
    gh.secretWrites += 1
    return { key_id: 'k1', key: 'cHVi' }
  },
  ghFetchOptional: async () => null,
}))
vi.mock('https://esm.sh/libsodium-wrappers@0.7.13', () => ({
  default: {
    ready: Promise.resolve(),
    from_base64: () => new Uint8Array(),
    crypto_box_seal: () => new Uint8Array(),
    to_base64: () => 'sealed',
    base64_variants: { ORIGINAL: 1 },
  },
}))
const gh = vi.hoisted(() => ({ mode: 'forbidden' as 'forbidden' | 'limited' | 'ok', secretWrites: 0 }))

// ── recording fake DB ────────────────────────────────────────────────────────
interface Op {
  table: string
  op: 'select' | 'insert' | 'update'
  payload?: Record<string, unknown>
  filters: Array<[string, string, unknown]>
}
let ops: Op[] = []
let selectResults: Record<string, unknown> = {}
let updateRows: unknown[] = [{ id: 'x' }]

function builder(table: string) {
  const op: Op = { table, op: 'select', filters: [] }
  ops.push(op)
  const result = () => {
    if (op.op === 'select') return { data: selectResults[table] ?? null, error: null }
    if (op.op === 'insert') return { data: { id: `new-${table}` }, error: null }
    return { data: updateRows, error: null }
  }
  const b: Record<string, unknown> = {
    select: () => b,
    insert: (payload: Record<string, unknown>) => { op.op = 'insert'; op.payload = payload; return b },
    update: (payload: Record<string, unknown>) => { op.op = 'update'; op.payload = payload; return b },
    eq: (k: string, v: unknown) => { op.filters.push(['eq', k, v]); return b },
    neq: (k: string, v: unknown) => { op.filters.push(['neq', k, v]); return b },
    like: (k: string, v: unknown) => { op.filters.push(['like', k, v]); return b },
    maybeSingle: async () => result(),
    single: async () => result(),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  }
  return b
}
const db = { from: (t: string) => builder(t) }

// ── fake app harness ─────────────────────────────────────────────────────────
type Handler = (c: Ctx, next?: () => Promise<void>) => Promise<unknown> | unknown
interface Ctx {
  req: { param: (k: string) => string | undefined; json: () => Promise<unknown>; text: () => Promise<string>; header: () => undefined; query: () => undefined; url: string; path: string }
  get: (k: string) => unknown
  set: (k: string, v: unknown) => void
  json: (body: Record<string, unknown>, status?: number) => { body: Record<string, unknown>; status: number }
}

async function call(register: (app: never) => void, path: string, projectId: string, body: unknown) {
  let handlers: Handler[] | null = null
  const app = {
    post: (p: string, ...h: Handler[]) => { if (p === path) handlers = h },
    get: () => {}, put: () => {}, patch: () => {}, delete: () => {},
  }
  register(app as never)
  if (!handlers) throw new Error(`route ${path} not registered`)
  const hs = handlers as Handler[]
  const c: Ctx = {
    req: { param: (k) => (k === 'id' ? projectId : undefined), json: async () => body, text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)), header: () => undefined, query: () => undefined, url: 'https://x/', path },
    get: (k) => (k === 'userId' ? 'user-a' : undefined),
    set: () => {},
    json: (b, status = 200) => ({ body: b, status }),
  }
  let result: unknown
  const run = async (i: number): Promise<void> => {
    if (i === hs.length - 1) { result = await hs[i](c); return }
    await hs[i](c, () => run(i + 1))
  }
  await run(0)
  return result as { body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } }; status: number }
}

type KeysRoutes = typeof import('../../supabase/functions/api/routes/project-keys.ts')
type CiRoutes = typeof import('../../supabase/functions/api/routes/project-ci-secrets.ts')
let keys: KeysRoutes
let ci: CiRoutes

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => 'https://abc.supabase.co' } }
  keys = await import('../../supabase/functions/api/routes/project-keys.ts')
  ci = await import('../../supabase/functions/api/routes/project-ci-secrets.ts')
})

const PID = '11111111-1111-4111-8111-111111111111'
const KEY_ID = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  ops = []
  selectResults = {}
  updateRows = [{ id: 'x' }]
})

describe('POST /keys/rotate (QA bug 31)', () => {
  const rotate = (body: unknown) => call(keys.registerProjectKeysRoutes, '/v1/admin/projects/:id/keys/rotate', PID, body)

  const keyWrites = () => ops.filter((o) => o.table === 'project_api_keys' && o.op !== 'select')
  beforeEach(() => {
    selectResults.projects = { id: PID, name: 'glot' }
  })

  it('a body that is not JSON revokes nothing', async () => {
    const res = await rotate('mushi_aaa111')
    expect(res.status).toBe(400)
    expect(res.body.error?.code).toBe('INVALID_KEY')
    expect(keyWrites()).toEqual([])
  })

  it('mints first with the old scopes and label, then revokes only the named key', async () => {
    selectResults.project_api_keys = [
      { id: KEY_ID, key_prefix: 'mushi_mcp001', label: 'MCP · Cursor', scopes: ['mcp:read', 'mcp:write'] },
      { id: 'other-key', key_prefix: 'mushi_sdk001', label: 'sdk', scopes: ['report:write'] },
    ]
    const res = await rotate({ keyId: KEY_ID })
    expect(res.status).toBe(201)
    const writes = keyWrites()
    expect(writes[0].op).toBe('insert')
    expect(writes[0].payload).toMatchObject({ scopes: ['mcp:read', 'mcp:write'], label: 'MCP · Cursor', is_active: true })
    // The revoke is pinned to this key's id, never the whole project, and
    // never the key just minted.
    const revoke = writes.find((o) => o.op === 'update' && o.payload?.is_active === false)!
    expect(revoke.filters).toContainEqual(['eq', 'id', KEY_ID])
    expect(revoke.filters).toContainEqual(['neq', 'id', 'new-project_api_keys'])
    expect(res.body.data).toMatchObject({ revoked: 1, revoked_prefixes: ['mushi_mcp001'] })
  })

  it('an empty body keeps the legacy call: every other key is revoked, after the new one exists', async () => {
    selectResults.project_api_keys = [
      { id: KEY_ID, key_prefix: 'mushi_mcp001', label: 'MCP · Cursor', scopes: ['mcp:read'] },
      { id: 'other-key', key_prefix: 'mushi_sdk001', label: 'sdk', scopes: ['report:write'] },
    ]
    const res = await rotate(undefined)
    expect(res.status).toBe(201)
    const writes = keyWrites()
    expect(writes[0].op).toBe('insert')
    const revoke = writes.find((o) => o.op === 'update' && o.payload?.is_active === false)!
    expect(revoke.filters).toContainEqual(['neq', 'id', 'new-project_api_keys'])
    expect(revoke.filters.some(([op, k]) => op === 'eq' && k === 'id')).toBe(false)
    expect(res.body.data).toMatchObject({ revoked: 2 })
  })

  it('a key that is gone or already revoked is a 404, with no new key minted', async () => {
    selectResults.project_api_keys = []
    const res = await rotate({ keyId: KEY_ID })
    expect(res.status).toBe(404)
    expect(ops.some((o) => o.op === 'insert')).toBe(false)
  })
})

describe('DELETE-style revoke reports a no-op (QA bug 260)', () => {
  it('returns 404 when no active row matched', async () => {
    let handlers: Handler[] | null = null
    const app = {
      delete: (p: string, ...h: Handler[]) => { if (p === '/v1/admin/projects/:id/keys/:keyId') handlers = h },
      get: () => {}, put: () => {}, patch: () => {}, post: () => {},
    }
    keys.registerProjectKeysRoutes(app as never)
    updateRows = []
    const c: Ctx = {
      req: { param: (k) => (k === 'id' ? PID : k === 'keyId' ? KEY_ID : undefined), json: async () => ({}), header: () => undefined, query: () => undefined, url: '', path: '' },
      get: (k) => (k === 'userId' ? 'user-a' : undefined),
      set: () => {},
      json: (b, status = 200) => ({ body: b, status }),
    }
    const hs = handlers as unknown as Handler[]
    const res = (await hs[hs.length - 1](c)) as { status: number }
    expect(res.status).toBe(404)
  })
})

// User-walk 2026-12-06: the Revoke dialog had nowhere to say why; the audit row only named the key.
describe('DELETE revoke keeps the optional reason in the audit row', () => {
  async function revoke(json: () => Promise<unknown>) {
    ops = []
    let handlers: Handler[] | null = null
    const app = {
      delete: (p: string, ...h: Handler[]) => { if (p === '/v1/admin/projects/:id/keys/:keyId') handlers = h },
      get: () => {}, put: () => {}, patch: () => {}, post: () => {},
    }
    keys.registerProjectKeysRoutes(app as never)
    selectResults = { project_api_keys: { id: KEY_ID, key_prefix: 'mushi_ab12', label: 'CI' } }
    const c: Ctx = {
      req: { param: (k) => (k === 'id' ? PID : k === 'keyId' ? KEY_ID : undefined), json, text: async () => '', header: () => undefined, query: () => undefined, url: '', path: '' },
      get: (k) => (k === 'userId' ? 'user-a' : undefined),
      set: () => {},
      json: (b, status = 200) => ({ body: b, status }),
    }
    const hs = handlers as unknown as Handler[]
    const res = (await hs[hs.length - 1](c)) as { status: number }
    const audit = ops.find((o) => o.table === 'audit_logs' && o.op === 'insert')
    const revoked = ops.find((o) => o.table === 'project_api_keys' && o.op === 'update')
    return { res, metadata: (audit?.payload as { metadata?: Record<string, unknown> } | undefined)?.metadata, revoked }
  }

  it('saves the reason, cleaned and capped, with the key it names', async () => {
    const { res, metadata, revoked } = await revoke(async () => ({ reason: '  Leaked in a CI log' + String.fromCharCode(7) + ' (#412)  ' }))
    expect(res.status).toBe(200)
    expect(revoked).toBeDefined()
    expect(metadata).toMatchObject({ key_prefix: 'mushi_ab12', label: 'CI', reason: 'Leaked in a CI log  (#412)' })
    const long = await revoke(async () => ({ reason: 'x'.repeat(800) }))
    expect((long.metadata?.reason as string).length).toBe(500)
  })

  it('still revokes with no body or a blank reason, and stores no reason', async () => {
    const none = await revoke(async () => { throw new SyntaxError('Unexpected end of JSON input') })
    expect(none.res.status).toBe(200)
    expect(none.revoked).toBeDefined()
    expect(none.metadata).not.toHaveProperty('reason')
    const blank = await revoke(async () => ({ reason: '   ' }))
    expect(blank.metadata).not.toHaveProperty('reason')
  })
})

describe('POST /sync-ci-secrets (QA bug 30)', () => {
  it('when GitHub refuses the write, the old ci-auto key stays active', async () => {
    gh.mode = 'forbidden'
    selectResults.projects = { id: PID, slug: 'acme' }
    selectResults.project_repos = { repo_url: 'https://github.com/acme/app', github_app_installation_id: 7 }
    vi.stubGlobal('fetch', vi.fn(async () => response(NO_ACTIONS_WRITE)))
    const res = await call(ci.registerProjectCiSecretsRoutes, '/v1/admin/projects/:id/sync-ci-secrets', PID, {})
    vi.unstubAllGlobals()
    expect(res.body.error?.code).toBe('GH_SECRETS_FORBIDDEN')
    const keyWrites = ops.filter((o) => o.table === 'project_api_keys' && o.op !== 'select')
    // Only the new key is inserted; no update deactivates the old ci-auto key.
    expect(keyWrites.map((o) => o.op)).toEqual(['insert'])
    expect(res.body.data).toMatchObject({ priorKeysRevoked: [] })
  })

  it('a rate limit is not a missing permission: each name says when to try again', async () => {
    gh.mode = 'limited'
    selectResults.projects = { id: PID, slug: 'acme' }
    selectResults.project_repos = { repo_url: 'https://github.com/acme/app', github_app_installation_id: 7 }
    vi.stubGlobal('fetch', vi.fn(async () => response(SECONDARY_LIMIT)))
    const res = await call(ci.registerProjectCiSecretsRoutes, '/v1/admin/projects/:id/sync-ci-secrets', PID, {})
    vi.unstubAllGlobals()
    expect(res.body.error).toBeUndefined()
    const data = res.body.data as { written: string[]; failed: Array<{ reason: string }> }
    expect(data.written).toEqual([])
    expect(data.failed.length).toBeGreaterThan(0)
    for (const f of data.failed) expect(f.reason).toMatch(/limiting how many requests/)
  })

  it('revokes the older ci-auto keys only after GitHub accepted the new key, and never the new one', async () => {
    gh.mode = 'ok'
    gh.secretWrites = 0
    selectResults.projects = { id: PID, slug: 'acme' }
    selectResults.project_repos = { repo_url: 'https://github.com/acme/app', github_app_installation_id: 7 }
    updateRows = [{ key_prefix: 'mushi_old111' }]
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    const res = await call(ci.registerProjectCiSecretsRoutes, '/v1/admin/projects/:id/sync-ci-secrets', PID, {})
    vi.unstubAllGlobals()
    expect(res.body.ok).toBe(true)
    expect(gh.secretWrites).toBeGreaterThan(0)
    const keyWrites = ops.filter((o) => o.table === 'project_api_keys' && o.op !== 'select')
    expect(keyWrites.map((o) => o.op)).toEqual(['insert', 'update'])
    expect(keyWrites[1].filters).toEqual(
      expect.arrayContaining([
        ['like', 'label', 'ci-auto:%'],
        ['neq', 'id', 'new-project_api_keys'],
      ]),
    )
    expect(res.body.data).toMatchObject({ priorKeysRevoked: ['mushi_old111'] })
  })
})
