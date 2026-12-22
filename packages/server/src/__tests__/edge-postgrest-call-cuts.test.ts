/**
 * FILE: edge-postgrest-call-cuts.test.ts
 * PURPOSE: mushi's own edge functions made about 300k PostgREST calls a day
 *          (Supabase edge_logs, 2026-11-28), mostly repeats of the same
 *          lookup inside one worker or a no-op write. Each cut keeps its
 *          security rule:
 *   - an API key row is reused for 30 s per worker; a miss or a failed read
 *     is never kept;
 *   - the heartbeat PATCH is sent once per key per 30 s per worker, the
 *     sticky browser_seen_at PATCH only while the row has it unset, and the
 *     SDK observation only when the heartbeat write landed;
 *   - an allowed project-access answer is reused for 30 s by API keys only; a refusal is not,
 *     and an account key's project limit is checked on every call;
 *   - a resolved GitHub token and a project's repo rows are reused for 60 s;
 *     "no token" is not kept;
 *   - the Sentry callers read only the Sentry token from Vault;
 *   - (2026-11-30) the org-member activity touch is sent once per org and
 *     user per 5 min per worker, and again after a failed one; the worker
 *     heartbeat's access check reads every app in one call.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

type Call = { table: string; op: 'select' | 'update'; patch?: Record<string, unknown> }

const state = vi.hoisted(() => ({
  calls: [] as Call[],
  keyReply: { data: null as unknown, error: null as unknown },
  heartbeatRows: [] as unknown[],
  observations: [] as unknown[],
  rpcs: [] as string[],
  touchError: null as unknown,
}))

/** A query builder that records what it was asked and answers from `state`. */
function chain(table: string) {
  let call: Call = { table, op: 'select' }
  const q: Record<string, unknown> = {}
  for (const m of ['eq', 'is', 'in', 'or', 'order', 'limit']) q[m] = () => q
  q.select = () => q
  q.update = (patch: Record<string, unknown>) => {
    call = { table, op: 'update', patch }
    return q
  }
  q.single = () => {
    state.calls.push(call)
    return Promise.resolve(state.keyReply)
  }
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    state.calls.push(call)
    const isHeartbeat = call.op === 'update' && call.patch && 'last_seen_at' in call.patch
    return Promise.resolve({ data: isHeartbeat ? state.heartbeatRows : null, error: null }).then(ok, bad)
  }
  return q
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: (t: string) => chain(t),
    rpc: (fn: string) => {
      state.rpcs.push(fn)
      // user_requires_mfa (ADR 0093): this person needs no second step.
      const reply = Promise.resolve({ data: fn === 'user_requires_mfa' ? false : null, error: fn === 'touch_org_member_activity' ? state.touchError : null })
      return { abortSignal: () => reply, then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => reply.then(ok, bad) }
    },
    // jwtAuth verifies a console token locally (getClaims).
    auth: { getClaims: async () => ({ data: { claims: { sub: '7000000c-0000-4000-8000-000000000000', role: 'authenticated' } }, error: null }) },
  }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sdk-observation.ts', () => ({
  upsertProjectSdkObservationAsync: (_db: unknown, input: unknown) => state.observations.push(input),
}))
vi.mock('../../supabase/functions/_shared/setup-funnel.ts', () => ({ emitFunnelEvent: () => Promise.resolve() }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({
  emitFunnelStep: () => Promise.resolve(),
  funnelStepMemo: { claim: () => false },
}))

let auth: typeof import('../../supabase/functions/_shared/auth.ts')
let shared: typeof import('../../supabase/functions/api/shared.ts')
let keyScope: typeof import('../../supabase/functions/_shared/key-project-scope.ts')
let writeScope: typeof import('../../supabase/functions/_shared/request-write-scope.ts')
let accessScope: typeof import('../../supabase/functions/_shared/request-access-scope.ts')
let github: typeof import('../../supabase/functions/_shared/github.ts')
let settings: typeof import('../../supabase/functions/_shared/integration-settings.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  auth = await import('../../supabase/functions/_shared/auth.ts')
  shared = await import('../../supabase/functions/api/shared.ts')
  keyScope = await import('../../supabase/functions/_shared/key-project-scope.ts')
  writeScope = await import('../../supabase/functions/_shared/request-write-scope.ts')
  accessScope = await import('../../supabase/functions/_shared/request-access-scope.ts')
  github = await import('../../supabase/functions/_shared/github.ts')
  settings = await import('../../supabase/functions/_shared/integration-settings.ts')
})

const P = '1000000c-0000-4000-8000-000000000000'
const ORG = '5000000c-0000-4000-8000-000000000000'
const KEY_ROW = {
  id: 'key-1',
  key_prefix: 'mushi_te',
  project_id: P,
  is_org_scoped: false,
  allowed_project_ids: null,
  is_active: true,
  scopes: ['report:write'],
  owner_user_id: 'owner-1',
  last_seen_origin: null,
  browser_seen_at: null as string | null,
  projects: { name: 'App' },
}

beforeEach(() => {
  state.calls = []
  state.observations = []
  state.rpcs = []
  state.touchError = null
  state.heartbeatRows = [{ id: 'key-1', owner_user_id: 'owner-1', last_seen_at: null }]
  state.keyReply = { data: { ...KEY_ROW }, error: null }
})

afterEach(() => vi.useRealTimers())

function sdkCtx(headers: Record<string, string>, path = '/v1/sdk/session') {
  const vars: Record<string, unknown> = {}
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    get: (k: string) => vars[k],
    set: (k: string, v: unknown) => {
      vars[k] = v
    },
    req: { header: (k: string) => lower[k.toLowerCase()], query: () => undefined, path, method: 'POST', url: `https://x${path}` },
    json: (body: unknown, status = 200, extra?: Record<string, string>) => ({ body, status, headers: extra }),
  }
}

const SDK = {
  'X-Mushi-Api-Key': 'mushi_test_key',
  'X-Mushi-SDK-Package': '@mushi-mushi/web',
  'X-Mushi-SDK-Version': '1.40.0',
}
const flush = () => new Promise((r) => setTimeout(r, 0))
const keyReads = () => state.calls.filter((c) => c.table === 'project_api_keys' && c.op === 'select').length
const keyWrites = (field: string) =>
  state.calls.filter((c) => c.table === 'project_api_keys' && c.op === 'update' && c.patch && field in c.patch).length

describe('API key row cache', () => {
  it('reads a key once for repeated requests, across both middlewares, and again after 30 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const next = vi.fn(async () => {})
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    // An SDK key is refused here (no mcp:read), but only after the same cached lookup.
    await auth.adminOrApiKey({ scope: 'mcp:read' })(sdkCtx(SDK, '/v1/admin/x') as never, next)
    expect(keyReads()).toBe(1)
    vi.setSystemTime(Date.now() + 30_001)
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    expect(keyReads()).toBe(2)
  })

  it('never keeps a missing key or a failed read', async () => {
    const next = vi.fn(async () => {})
    state.keyReply = { data: null, error: { code: 'PGRST116', message: 'no rows' } }
    expect(((await auth.apiKeyAuth(sdkCtx(SDK) as never, next)) as { status: number }).status).toBe(401)
    state.keyReply = { data: null, error: { code: '57014', message: 'statement timeout' } }
    expect(((await auth.apiKeyAuth(sdkCtx(SDK) as never, next)) as { status: number }).status).toBe(503)
    state.keyReply = { data: { ...KEY_ROW }, error: null }
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    expect(keyReads()).toBe(3)
    expect(next).toHaveBeenCalledTimes(2)
  })
})

describe('SDK heartbeat writes', () => {
  it('sends the heartbeat and browser_seen_at once, and the observation once, for a burst of browser requests', async () => {
    const next = vi.fn(async () => {})
    for (let i = 0; i < 5; i++) await auth.apiKeyAuth(sdkCtx({ ...SDK, Origin: 'https://app.example' }) as never, next)
    await flush()
    expect(keyWrites('last_seen_at')).toBe(1)
    expect(keyWrites('browser_seen_at')).toBe(1)
    expect(state.observations).toHaveLength(1)
  })

  it('does not resend browser_seen_at when the row already has it', async () => {
    state.keyReply = { data: { ...KEY_ROW, browser_seen_at: '2026-11-01T00:00:00Z' }, error: null }
    await auth.apiKeyAuth(sdkCtx({ ...SDK, Origin: 'https://app.example' }) as never, vi.fn(async () => {}))
    await flush()
    expect(keyWrites('browser_seen_at')).toBe(0)
    expect(keyWrites('last_seen_at')).toBe(1)
  })

  it('skips the observation when another worker already wrote the heartbeat this window', async () => {
    state.heartbeatRows = []
    await auth.apiKeyAuth(sdkCtx(SDK) as never, vi.fn(async () => {}))
    await flush()
    expect(keyWrites('last_seen_at')).toBe(1)
    expect(state.observations).toHaveLength(0)
  })

  // 5 min since 2026-11-29 (was 30 s): every reader of last_seen_at works in days.
  it('holds the heartbeat for 5 minutes, then sends it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const next = vi.fn(async () => {})
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    vi.setSystemTime(Date.now() + 60_000)
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    await flush()
    expect(keyWrites('last_seen_at')).toBe(1)
    vi.setSystemTime(Date.now() + 4 * 60_000 + 1)
    await auth.apiKeyAuth(sdkCtx(SDK) as never, next)
    await flush()
    expect(keyWrites('last_seen_at')).toBe(2)
  })
})

describe('project access cache: API keys only (lead 2026-12-07)', () => {
  /** The check as an API key's request runs it. */
  const asKey = <T,>(fn: () => Promise<T>) => accessScope.runAsKeyRequest(fn)
  const keyCheck = (db: unknown, user: string, project: string) => asKey(() => shared.userCanAccessProject(db as never, user, project))
  function accessDb(role: string | null): FakeDb {
    return makeFakeDb({
      projects: [{ id: P, owner_id: 'someone-else', organization_id: ORG }],
      organization_members: role ? [{ organization_id: ORG, user_id: 'u1', role }] : [],
      project_members: [],
    })
  }

  it('reuses an allowed answer for 30 s, then reads again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const db = accessDb('member')
    const from = vi.spyOn(db, 'from')
    // Table reads plus the project_access_role RPC (one call per check since 2026-11-29).
    const calls = () => from.mock.calls.length + db.rpcCalls.length
    expect(await keyCheck(db, 'u1', P)).toEqual({ allowed: true, role: 'member' })
    const reads = calls()
    expect(reads).toBe(1)
    expect(await keyCheck(db, 'u1', P)).toEqual({ allowed: true, role: 'member' })
    expect(calls()).toBe(reads)
    vi.setSystemTime(Date.now() + 30_001)
    db.table('organization_members').splice(0)
    expect(await keyCheck(db, 'u1', P)).toEqual({ allowed: false, role: null })
  })

  it('never keeps a refusal, so a new member gets in at once', async () => {
    const db = accessDb(null)
    expect((await keyCheck(db, 'u1', P)).allowed).toBe(false)
    db.table('organization_members').push({ organization_id: ORG, user_id: 'u1', role: 'admin' })
    expect(await keyCheck(db, 'u1', P)).toEqual({ allowed: true, role: 'admin' })
  })

  it('a changing request reads afresh: a removed member is refused at once, and the kept answer is dropped', async () => {
    const db = makeFakeDb({
      projects: [{ id: P, owner_id: 'someone-else', organization_id: ORG }],
      organization_members: [{ organization_id: ORG, user_id: 'u-removed', role: 'member' }],
      project_members: [],
    })
    // A read keeps the allowed answer.
    expect(await keyCheck(db, 'u-removed', P)).toEqual({ allowed: true, role: 'member' })
    db.table('organization_members').splice(0)
    // Within 30 s a read may still be served from the kept answer...
    expect(await keyCheck(db, 'u-removed', P)).toEqual({ allowed: true, role: 'member' })
    // ...but a write never is.
    const write = await asKey(() => writeScope.runForRequestMethod('PATCH', () => shared.userCanAccessProject(db as never, 'u-removed', P)))
    expect(write).toEqual({ allowed: false, role: null })
    // The fresh refusal dropped the kept answer, so reads on this worker follow it too.
    expect(await keyCheck(db, 'u-removed', P)).toEqual({ allowed: false, role: null })
  })

  it('a lowered role takes effect on the next write, for the several-apps check too', async () => {
    const db = makeFakeDb({
      projects: [{ id: P, owner_id: 'someone-else', organization_id: ORG }],
      organization_members: [{ organization_id: ORG, user_id: 'u-lowered', role: 'admin' }],
      project_members: [],
    })
    const ctx = { get: () => undefined }
    expect((await asKey(() => shared.callerCanAccessProjects(ctx as never, db as never, 'u-lowered', [P]))).get(P)).toEqual({ allowed: true, role: 'admin' })
    db.table('organization_members')[0]!.role = 'viewer'
    expect((await asKey(() => shared.callerCanAccessProjects(ctx as never, db as never, 'u-lowered', [P]))).get(P)).toEqual({ allowed: true, role: 'admin' })
    const write = await asKey(() => writeScope.runForRequestMethod('POST', () => shared.callerCanAccessProjects(ctx as never, db as never, 'u-lowered', [P])))
    // Read afresh (the role is now viewer), and since review r5 a viewer role is no access in a
    // changing request, so the write is refused outright.
    expect(write.get(P)).toEqual({ allowed: false, role: null })
  })

  it('only GET, HEAD and OPTIONS count as reads', () => {
    for (const m of ['GET', 'head', 'OPTIONS']) expect(writeScope.isWriteMethod(m)).toBe(false)
    for (const m of ['POST', 'PATCH', 'PUT', 'DELETE', 'post']) expect(writeScope.isWriteMethod(m)).toBe(true)
  })

  it("still applies an account key's project limit on a cached answer", async () => {
    const db = accessDb('owner')
    expect((await keyCheck(db, 'u1', P)).allowed).toBe(true)
    const limited = await keyScope.runWithKeyProjectScope('u1', ['other-project'], () =>
      keyCheck(db, 'u1', P),
    )
    expect(limited).toEqual({ allowed: false, role: null })
  })

  it('a console session never uses it: a removed member or a lowered role counts on the next request', async () => {
    const db = accessDb('admin')
    const console = () => accessScope.runAsConsoleRead('u1', () => shared.userCanAccessProject(db as never, 'u1', P))
    await keyCheck(db, 'u1', P)
    db.table('organization_members')[0]!.role = 'viewer'
    expect(await console()).toEqual({ allowed: true, role: 'viewer' })
    db.table('organization_members').splice(0)
    expect(await console()).toEqual({ allowed: false, role: null })
  })

  it('one console read shares one lookup, for one app asked often or several at once; it ends with the handler', async () => {
    const db = accessDb('member')
    const Q = P.replace('1', '2')
    db.table('projects').push({ id: Q, owner_id: 'u1', organization_id: ORG })
    let later: () => Promise<unknown> = async () => null
    await accessScope.runAsConsoleRead('u1', async () => {
      const ask = (id: string) => shared.userCanAccessProject(db as never, 'u1', id)
      await Promise.all([ask(P), ask(Q), ask(P)])
      await ask(P)
      expect(db.rpcCalls).toHaveLength(1)
      // A stream that goes on after the answer started: bound to this request, asked later.
      const { AsyncResource } = await import('node:async_hooks')
      later = AsyncResource.bind(() => ask(P)) as never
    })
    db.table('organization_members').splice(0)
    expect(await later()).toEqual({ allowed: false, role: null })
  })
})

describe('org member activity touch', () => {
  const ORG_B = '5000000d-0000-4000-8000-000000000000'
  const consoleCtx = (org: string) => sdkCtx({ Authorization: 'Bearer console-token', 'X-Mushi-Org-Id': org }, '/v1/admin/x')
  const touches = () => state.rpcs.filter((f) => f === 'touch_org_member_activity').length

  it('sends one touch per org and user per 5 minutes per worker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const next = vi.fn(async () => {})
    for (let i = 0; i < 3; i++) await auth.jwtAuth(consoleCtx(ORG) as never, next)
    expect(next).toHaveBeenCalledTimes(3)
    expect(touches()).toBe(1)
    await auth.jwtAuth(consoleCtx(ORG_B) as never, next)
    expect(touches()).toBe(2)
    vi.setSystemTime(Date.now() + 5 * 60_000 - 1_000)
    await auth.jwtAuth(consoleCtx(ORG) as never, next)
    expect(touches()).toBe(2)
    vi.setSystemTime(Date.now() + 1_001)
    await auth.jwtAuth(consoleCtx(ORG) as never, next)
    expect(touches()).toBe(3)
  })

  it('runs a changing console request inside the write scope, and a read outside it', async () => {
    const seen: boolean[] = []
    const next = vi.fn(async () => {
      seen.push(writeScope.inWriteRequest())
    })
    const post = consoleCtx(ORG)
    await auth.jwtAuth(post as never, next)
    const get = consoleCtx(ORG)
    ;(get.req as { method: string }).method = 'GET'
    await auth.jwtAuth(get as never, next)
    expect(seen).toEqual([true, false])
    expect(writeScope.inWriteRequest()).toBe(false)
  })

  it('sends the next touch at once after a failed one', async () => {
    const next = vi.fn(async () => {})
    state.touchError = { code: 'XX000', message: 'boom' }
    await auth.jwtAuth(consoleCtx(ORG) as never, next)
    await flush()
    state.touchError = null
    await auth.jwtAuth(consoleCtx(ORG) as never, next)
    await flush()
    await auth.jwtAuth(consoleCtx(ORG) as never, next)
    expect(touches()).toBe(2)
    expect(next).toHaveBeenCalledTimes(3)
  })
})

describe('project access for several apps (worker heartbeat)', () => {
  const P2 = '1000000d-0000-4000-8000-000000000000'
  const P3 = '1000000e-0000-4000-8000-000000000000'
  const reqCtx = (vars: Record<string, unknown> = {}) => ({ get: (k: string) => vars[k] })
  function accessDb(opts: { missing?: boolean } = {}): FakeDb {
    return makeFakeDb(
      {
        projects: [
          { id: P, owner_id: 'someone-else', organization_id: ORG },
          { id: P2, owner_id: 'u1', organization_id: null },
          { id: P3, owner_id: 'someone-else', organization_id: null },
        ],
        organization_members: [{ organization_id: ORG, user_id: 'u1', role: 'viewer' }],
        project_members: [],
      },
      opts.missing ? { rpcError: (fn) => (fn === 'project_access_roles' ? { code: 'PGRST202', message: 'not found' } : null) } : {},
    )
  }
  const want = new Map([
    [P, { allowed: true, role: 'viewer' }],
    [P2, { allowed: true, role: 'owner' }],
    [P3, { allowed: false, role: null }],
  ])

  it('answers every app in one call, as the per-app check would, and reuses allowed answers', async () => {
    const db = accessDb()
    const from = vi.spyOn(db, 'from')
    const got = await accessScope.runAsKeyRequest(() => shared.callerCanAccessProjects(reqCtx() as never, db as never, 'u1', [P, P2, P3, P]))
    expect(got).toEqual(want)
    expect(db.rpcCalls.map((c) => c.fn)).toEqual(['project_access_roles'])
    expect(from).not.toHaveBeenCalled()
    for (const id of [P, P2, P3]) expect(await accessScope.runAsKeyRequest(() => shared.userCanAccessProject(db as never, 'u1', id))).toEqual(want.get(id))
    // P and P2 came from the cache; only the refused P3 was read again.
    expect(db.rpcCalls.map((c) => c.fn)).toEqual(['project_access_roles', 'project_access_role'])
  })

  it('falls back to one check per app while the function is missing', async () => {
    const db = accessDb({ missing: true })
    expect(await shared.callerCanAccessProjects(reqCtx() as never, db as never, 'u1', [P, P2, P3])).toEqual(want)
    expect(db.rpcCalls.map((c) => c.fn).sort()).toEqual(['project_access_role', 'project_access_role', 'project_access_role', 'project_access_roles'])
  })

  it("applies a bound key and an account key's project limit before reading", async () => {
    const db = accessDb()
    const bound = await shared.callerCanAccessProjects(reqCtx({ authMethod: 'apiKey', projectId: P2 }) as never, db as never, 'u1', [P, P2])
    expect(bound.get(P)).toEqual({ allowed: false, role: null })
    expect(bound.get(P2)).toEqual({ allowed: true, role: 'owner' })
    const limited = await keyScope.runWithKeyProjectScope('u1', [P], () =>
      shared.callerCanAccessProjects(reqCtx() as never, db as never, 'u1', [P, P2]),
    )
    expect(limited.get(P2)).toEqual({ allowed: false, role: null })
    expect(limited.get(P)).toEqual({ allowed: true, role: 'viewer' })
  })
})

describe('GitHub lookups', () => {
  function githubDb(ref: string | null): FakeDb {
    return makeFakeDb(
      {
        project_settings: [{ project_id: P, github_installation_token_ref: ref }],
        projects: [{ id: P, organization_id: null }],
        project_repos: [{ project_id: P, repo_url: 'https://github.com/o/r', is_primary: true, github_app_installation_id: null }],
      },
      { rpc: (fn) => (fn === 'vault_get_secret' ? 'ghp_secret' : null) },
    )
  }

  it('resolves a stored token once per minute per project', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const db = githubDb('vault://mushi/github/p')
    for (let i = 0; i < 3; i++) {
      expect(await github.resolveProjectGithubToken(db as never, P, null, { allowEnvFallback: false })).toBe('ghp_secret')
    }
    expect(db.rpcCalls.filter((c) => c.fn === 'vault_get_secret')).toHaveLength(1)
    vi.setSystemTime(Date.now() + 60_001)
    await github.resolveProjectGithubToken(db as never, P, null, { allowEnvFallback: false })
    expect(db.rpcCalls.filter((c) => c.fn === 'vault_get_secret')).toHaveLength(2)
  })

  it('does not keep "no token", so a token connected a moment ago works', async () => {
    const db = githubDb(null)
    expect(await github.resolveProjectGithubToken(db as never, P, null, { allowEnvFallback: false })).toBeNull()
    db.table('project_settings')[0].github_installation_token_ref = 'vault://mushi/github/p'
    expect(await github.resolveProjectGithubToken(db as never, P, null, { allowEnvFallback: false })).toBe('ghp_secret')
  })

  it("reads a project's repos once for repeated installation lookups", async () => {
    const db = githubDb(null)
    db.table('project_repos')[0].github_app_installation_id = 77
    const from = vi.spyOn(db, 'from')
    expect(await github.installationIdForRepo(db as never, P, 'o/r')).toBe(77)
    expect(await github.installationIdForAttempt(db as never, { project_id: P, pr_url: 'https://github.com/o/r/pull/3' })).toBe(77)
    expect(from.mock.calls.filter(([t]) => t === 'project_repos')).toHaveLength(1)
  })
})

describe('resolveAndDereferencePlatformSettings field list', () => {
  it('reads only the named secret from Vault and blanks the other refs', async () => {
    const db = makeFakeDb(
      {
        project_settings: [
          {
            project_id: P,
            sentry_org_slug: 'acme',
            sentry_auth_token_ref: 'vault://s',
            langfuse_secret_key_ref: 'vault://l',
            linear_api_key_ref: 'vault://n',
          },
        ],
        projects: [{ id: P, organization_id: null }],
      },
      { rpc: (_fn, args) => `secret-${String(args.secret_id)}` },
    )
    const { settings: got } = await settings.resolveAndDereferencePlatformSettings(db as never, P, ['sentry_auth_token_ref'])
    expect(got.sentry_auth_token_ref).toBe('secret-s')
    expect(got.sentry_org_slug).toBe('acme')
    expect(got.langfuse_secret_key_ref).toBeNull()
    expect(got.linear_api_key_ref).toBeNull()
    expect(db.rpcCalls).toEqual([{ fn: 'vault_get_secret', args: { secret_id: 's' } }])
  })
})

describe('live streams ask again every 60 s, afresh (MB-106, lead 2026-12-07)', () => {
  const K = '2000000c-0000-4000-8000-0000000000a1'
  const ctx = (vars: Record<string, unknown> = {}) => ({ get: (k: string) => vars[k] })
  const keyCtx = ctx({ authMethod: 'apiKey', apiKeyId: K })
  function streamDb(user: string, opts: { keyActive?: boolean; keyExpires?: string | null; member?: boolean } = {}): FakeDb {
    return makeFakeDb({
      projects: [{ id: P, owner_id: 'someone-else', organization_id: ORG }],
      organization_members: opts.member === false ? [] : [{ organization_id: ORG, user_id: user, role: 'member' }],
      project_members: [],
      project_api_keys: [{ id: K, is_active: opts.keyActive ?? true, expires_at: opts.keyExpires ?? null }],
    })
  }

  it('re-checks once a minute', () => {
    expect(shared.STREAM_ACCESS_RECHECK_MS).toBe(60_000)
  })

  it("ignores an API key's kept answer: someone removed stops watching at the next check", async () => {
    const db = streamDb('u-stream-1')
    expect(await accessScope.runAsKeyRequest(() => shared.userCanAccessProject(db as never, 'u-stream-1', P))).toEqual({ allowed: true, role: 'member' })
    db.table('organization_members').splice(0)
    // A plain read may still use the kept answer for 30 s; the stream's check does not.
    expect((await accessScope.runAsKeyRequest(() => shared.userCanAccessProject(db as never, 'u-stream-1', P))).allowed).toBe(true)
    expect(await accessScope.runAsKeyRequest(() => shared.stillHasAccess(keyCtx as never, db as never, 'u-stream-1', P))).toBe(false)
    // And the refusal drops the kept answer for the rest of the worker.
    expect((await accessScope.runAsKeyRequest(() => shared.userCanAccessProject(db as never, 'u-stream-1', P))).allowed).toBe(false)
  })

  it('ends a stream opened with a key that has since been revoked or has expired, though its owner still has access', async () => {
    expect(await shared.stillHasAccess(keyCtx as never, streamDb('u-stream-2') as never, 'u-stream-2', P)).toBe(true)
    expect(await shared.stillHasAccess(keyCtx as never, streamDb('u-stream-2', { keyActive: false }) as never, 'u-stream-2', P)).toBe(false)
    expect(await shared.stillHasAccess(keyCtx as never, streamDb('u-stream-2', { keyExpires: '2000-01-01T00:00:00Z' }) as never, 'u-stream-2', P)).toBe(false)
    expect(await shared.stillHasAccess(ctx({ authMethod: 'apiKey' }) as never, streamDb('u-stream-2') as never, 'u-stream-2', P)).toBe(false)
  })

  it("a console session's stream ends once the person is removed, and keeps going while they are not", async () => {
    expect(await shared.stillHasAccess(ctx() as never, streamDb('u-stream-3') as never, 'u-stream-3', P)).toBe(true)
    expect(await shared.stillHasAccess(ctx() as never, streamDb('u-stream-3', { member: false }) as never, 'u-stream-3', P)).toBe(false)
  })

  it('a failed read throws, so the stream ends and the client reconnects', async () => {
    const db = makeFakeDb(
      { projects: [{ id: P, owner_id: 'x', organization_id: ORG }], organization_members: [], project_members: [] },
      { rpcError: (fn) => (fn === 'project_access_role' ? { code: '57014', message: 'timeout' } : null) },
    )
    await expect(shared.stillHasAccess(ctx() as never, db as never, 'u-stream-4', P)).rejects.toThrow()
  })

  it('every long-lived stream asks again inside its loop', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions', f), 'utf8')
    for (const f of ['api/routes/fix-dispatch.ts', 'api/routes/a2a-tasks.ts', 'api/routes/sdk-upgrade.ts']) {
      const src = read(f)
      const loop = src.indexOf('while (elapsed <')
      expect(loop, f).toBeGreaterThan(0)
      expect(src.indexOf('stillHasAccess(', loop), f).toBeGreaterThan(loop)
      expect(src.indexOf('stillHasAccess(', loop) - loop, f).toBeLessThan(400)
    }
    expect(read('mcp/index.ts')).toMatch(/beats % 4 === 0 && !\(await stillWatching\(\)\)/)
  })
})

describe('the CLI is not the app (audit 2026-12-20)', () => {
  const cli = (key: string, extra: Record<string, string> = {}) => ({ 'X-Mushi-Api-Key': key, 'X-Mushi-Cli-Version': '0.41.0', 'User-Agent': 'node', ...extra })

  it('a report sent from a terminal records no check-in, and the app\'s next call still does', async () => {
    const next = vi.fn(async () => {})
    await auth.apiKeyAuth(sdkCtx(cli('mushi_cli_key'), '/v1/reports') as never, next)
    await flush()
    expect(next).toHaveBeenCalledTimes(1)
    expect(keyWrites('last_seen_at')).toBe(0)
    await auth.apiKeyAuth(sdkCtx({ ...SDK, 'X-Mushi-Api-Key': 'mushi_cli_key' }) as never, next)
    await flush()
    expect(keyWrites('last_seen_at')).toBe(1)
  })

  it('a page that claims to be the CLI still marks the key as seen in a browser', async () => {
    await auth.apiKeyAuth(sdkCtx(cli('mushi_page_key', { Origin: 'https://app.example' }), '/v1/reports') as never, vi.fn(async () => {}))
    await flush()
    expect(keyWrites('browser_seen_at')).toBe(1)
  })
})
