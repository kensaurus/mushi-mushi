/**
 * "Use the Supabase token saved for <other app>" (ADR 0115). An owner or
 * admin of both apps copies a saved token to this app; Mushi accepts it only
 * when the token proves it reaches THIS app's Supabase project. Refused
 * cases store nothing, and the value is never in an answer or an audit row.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let mod: typeof import('../../supabase/functions/api/routes/supabase-token-reuse.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  mod = await import('../../supabase/functions/api/routes/supabase-token-reuse.ts')
  HonoCtor = (await import('hono')).Hono
})

const ORG = '0000000a-0000-4000-8000-000000000000'
const OTHER_ORG = '0000000b-0000-4000-8000-000000000000'
const TARGET = '1000000a-0000-4000-8000-000000000000' // the app being connected
const SOURCE = '1000000b-0000-4000-8000-000000000000' // the app whose token is saved
const FOREIGN = '1000000c-0000-4000-8000-000000000000' // an app in another workspace
const SRC_KEY = '2000000a-0000-4000-8000-000000000000'
const FOREIGN_KEY = '2000000b-0000-4000-8000-000000000000'
const CURSOR_KEY = '2000000c-0000-4000-8000-000000000000'
const TOKEN = 'sbp_' + 'f'.repeat(40)
const TARGET_REF = 'trlzfrwhqhznkdxttnaq'
const NOW = new Date('2026-12-05T05:00:00Z')

function seed(over: { role?: string; targetRef?: string | null; sourceKey?: Record<string, unknown>; members?: unknown[] } = {}): FakeDb {
  const vault = new Map<string, string>([['v-src', TOKEN], ['v-foreign', TOKEN], ['v-cursor', 'crsr_x']])
  let n = 0
  return makeFakeDb(
    {
      projects: [
        { id: TARGET, name: 'tsumagoi', organization_id: ORG },
        { id: SOURCE, name: 'glot.it', organization_id: ORG },
        { id: FOREIGN, name: 'Elsewhere', organization_id: OTHER_ORG },
      ],
      organization_members: (over.members as never) ?? [
        { organization_id: ORG, user_id: 'user-a', role: over.role ?? 'owner' },
        { organization_id: OTHER_ORG, user_id: 'user-a', role: 'owner' },
      ],
      project_settings: [{ project_id: TARGET, supabase_project_ref: over.targetRef === undefined ? TARGET_REF : over.targetRef }, { project_id: SOURCE, supabase_project_ref: 'ixrdttionueowivjdlyb' }],
      byok_keys: [
        { id: SRC_KEY, project_id: SOURCE, organization_id: null, provider_slug: 'supabase', vault_secret_id: 'v-src', key_hint: '…ffff', label: 'read-only', status: 'active', test_status: 'ok', expires_at: '2027-01-29T00:00:00Z', ...over.sourceKey },
        { id: FOREIGN_KEY, project_id: FOREIGN, organization_id: null, provider_slug: 'supabase', vault_secret_id: 'v-foreign', key_hint: '…ffff', label: 'theirs', status: 'active', test_status: 'ok', expires_at: null },
        { id: CURSOR_KEY, project_id: SOURCE, organization_id: null, provider_slug: 'cursor', vault_secret_id: 'v-cursor', key_hint: '…x', label: 'cursor', status: 'active', test_status: 'ok', expires_at: null },
      ],
      byok_audit_log: [],
    },
    {
      autoId: true,
      rpc: (fn, args) => {
        if (fn === 'vault_get_secret') return vault.get(String(args.secret_id)) ?? null
        if (fn === 'vault_store_secret') {
          const id = `v-new-${++n}`
          vault.set(id, String(args.secret_value))
          return id
        }
        return null
      },
    },
  )
}

interface Harness {
  a: InstanceType<typeof import('hono').Hono>
  audits: unknown[]
  proofs: Array<{ token: string; ref: string }>
}

function app(db: FakeDb, opts: { proof?: 'ok' | 'error_auth'; httpStatus?: number; auditFails?: boolean; authMethod?: string; rateAllowed?: boolean } = {}): Harness {
  const audits: unknown[] = []
  const proofs: Array<{ token: string; ref: string }> = []
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    c.set('authMethod' as never, (opts.authMethod ?? 'jwt') as never)
    await next()
  })
  mod.registerSupabaseTokenReuseRoutes(a as never, {
    getServiceClient: () => db as never,
    jwtAuth: (async (_c: unknown, next: () => Promise<void>) => next()) as never,
    requireByok: (async (_c: unknown, next: () => Promise<void>) => next()) as never,
    claimRateLimit: (async () => ({ allowed: opts.rateAllowed ?? true })) as never,
    requireAudit: (async (c: { json: (b: unknown, s: number) => Response }, _db: unknown, entry: unknown) => {
      if (opts.auditFails) return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE' } }, 503)
      audits.push(entry)
      return null
    }) as never,
    prove: async (token, ref) => {
      proofs.push({ token, ref })
      const ok = (opts.proof ?? 'ok') === 'ok'
      return { status: ok ? 'ok' : 'error_auth', keyStatus: ok ? 'active' : 'auth_failed', detail: ok ? 'OK' : 'Supabase has no project with this ref, or the token cannot see it.', httpStatus: opts.httpStatus ?? (ok ? 201 : 404), latencyMs: 5 } as never
    },
    now: () => NOW,
  })
  return { a, audits, proofs }
}

const url = (p = TARGET) => `/v1/admin/projects/${p}/supabase-token/reuse`
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const stored = (db: FakeDb) => db.rpcCalls.filter((r) => r.fn === 'vault_store_secret')
const read = (db: FakeDb) => db.rpcCalls.filter((r) => r.fn === 'vault_get_secret')
const targetKeys = (db: FakeDb) => db.table('byok_keys').filter((k) => k.project_id === TARGET)

describe('the apps whose saved token this app may use', () => {
  it('lists only working Supabase tokens of other apps in this workspace, with names and hints, never a value', async () => {
    const db = seed()
    const { a } = app(db)
    const res = await a.request(url())
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('v-src')
    const data = (JSON.parse(text) as { data: { refSet: boolean; canReuse: boolean; hasWorkingToken: boolean; candidates: Array<{ keyId: string; appName: string; keyHint: string }> } }).data
    expect(data).toMatchObject({ refSet: true, canReuse: true, hasWorkingToken: false })
    expect(data.candidates).toEqual([{ keyId: SRC_KEY, appName: 'glot.it', label: 'read-only', keyHint: '…ffff', expiresAt: '2027-01-29T00:00:00Z' }])
    expect(read(db)).toHaveLength(0)
  })

  it('says the project ref is missing, and hides a token that stopped working or expired', async () => {
    expect(((await (await app(seed({ targetRef: null })).a.request(url())).json()) as { data: { refSet: boolean; canReuse: boolean } }).data).toMatchObject({ refSet: false, canReuse: false })
    for (const sourceKey of [{ test_status: 'error_auth' }, { status: 'disabled' }, { expires_at: '2026-12-01T00:00:00Z' }]) {
      const data = ((await (await app(seed({ sourceKey })).a.request(url())).json()) as { data: { candidates: unknown[] } }).data
      expect(data.candidates).toEqual([])
    }
  })

  it('a member (not owner or admin) gets nothing', async () => {
    const res = await app(seed({ role: 'member' })).a.request(url())
    expect(res.status).toBe(403)
  })
})

describe('reusing a saved token', () => {
  it('copies it after the proof on THIS app’s ref: a new Vault secret and key row, audited without the value', async () => {
    const db = seed()
    const { a, audits, proofs } = app(db)
    const res = await a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(JSON.parse(text).data).toMatchObject({ keyHint: '…ffff', sourceApp: 'glot.it', ref: TARGET_REF, label: 'read-only (from glot.it)' })
    expect(proofs).toEqual([{ token: TOKEN, ref: TARGET_REF }])
    expect(stored(db)).toHaveLength(1)
    const rows = targetKeys(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ provider_slug: 'supabase', organization_id: null, status: 'active', test_status: 'ok', key_hint: '…ffff', created_by: 'user-a', expires_at: '2027-01-29T00:00:00Z' })
    // Its own secret: removing or rotating one app's key never breaks the other.
    expect(rows[0]!.vault_secret_id).not.toBe('v-src')
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ projectId: TARGET, action: 'byok.supabase_token_reused', metadata: { source_project_id: SOURCE, source_key_id: SRC_KEY, ref: TARGET_REF } })
    expect(JSON.stringify(audits)).not.toContain(TOKEN)
    expect(JSON.stringify(db.table('byok_audit_log'))).not.toContain(TOKEN)
  })

  it('REFUSED: the token cannot reach this app’s project. Nothing is stored, and the answer says what to do', async () => {
    const db = seed()
    const { a, audits } = app(db, { proof: 'error_auth', httpStatus: 404 })
    const res = await a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('PROOF_FAILED')
    expect(body.error.message).toBe(`The token saved for glot.it does not reach ${TARGET_REF}, so Mushi Mushi did not save it here. Create a read-only token that includes tsumagoi's Supabase project (${TARGET_REF}) in Supabase › Account › Access tokens, then paste it here under Supabase (read-only) › Add key.`)
    expect(JSON.stringify(body)).not.toContain(TOKEN)
    expect(stored(db)).toHaveLength(0)
    expect(targetKeys(db)).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })

  it('REFUSED: the caller is not an owner or admin of the source app. The saved token is never read', async () => {
    // Both apps are in one workspace, so the role there is the role in both: a member of it is refused.
    const db = seed({ role: 'member' })
    const { a, proofs } = app(db)
    const res = await a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(403)
    expect(read(db)).toHaveLength(0)
    expect(proofs).toHaveLength(0)
    expect(targetKeys(db)).toHaveLength(0)
  })

  it('REFUSED: a key of an app in another workspace, even one the caller owns, reads as not found', async () => {
    const db = seed()
    const { a, proofs } = app(db)
    const res = await a.request(url(), post({ sourceKeyId: FOREIGN_KEY }))
    expect(res.status).toBe(404)
    expect(read(db)).toHaveLength(0)
    expect(proofs).toHaveLength(0)
  })

  it('REFUSED: not a Supabase token, or one not working at its app', async () => {
    const cursor = seed()
    expect((await app(cursor).a.request(url(), post({ sourceKeyId: CURSOR_KEY }))).status).toBe(409)
    expect(read(cursor)).toHaveLength(0)
    for (const sourceKey of [{ status: 'disabled' }, { test_status: 'error_auth' }, { expires_at: '2026-12-01T00:00:00Z' }]) {
      const db = seed({ sourceKey })
      const res = await app(db).a.request(url(), post({ sourceKeyId: SRC_KEY }))
      expect(res.status).toBe(409)
      expect(read(db)).toHaveLength(0)
    }
  })

  it('REFUSED: no project ref here yet. No proof call, nothing read', async () => {
    const db = seed({ targetRef: null })
    const { a, proofs } = app(db)
    const res = await a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NO_PROJECT_REF')
    expect(read(db)).toHaveLength(0)
    expect(proofs).toHaveLength(0)
  })

  it('REFUSED: an API key (CLI, MCP) cannot do it; the console can', async () => {
    const db = seed()
    const res = await app(db, { authMethod: 'apiKey' }).a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(403)
    expect(read(db)).toHaveLength(0)
  })

  it('REFUSED: the same token is already here (409), and over the hourly cap (429)', async () => {
    const dup = seed()
    dup.table('byok_keys').push({ id: '2000000d-0000-4000-8000-000000000000', project_id: TARGET, organization_id: null, provider_slug: 'supabase', vault_secret_id: 'v-src', key_hint: '…ffff', label: 'x', status: 'auth_failed', test_status: 'error_auth' })
    const r1 = await app(dup).a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(r1.status).toBe(409)
    expect(stored(dup)).toHaveLength(0)
    const capped = seed()
    const { a, proofs } = app(capped, { rateAllowed: false })
    expect((await a.request(url(), post({ sourceKeyId: SRC_KEY }))).status).toBe(429)
    expect(proofs).toHaveLength(0)
    expect(read(capped)).toHaveLength(0)
  })

  it('REFUSED: the audit row cannot be written (503). Nothing is stored', async () => {
    const db = seed()
    const res = await app(db, { auditFails: true }).a.request(url(), post({ sourceKeyId: SRC_KEY }))
    expect(res.status).toBe(503)
    expect(stored(db)).toHaveLength(0)
    expect(targetKeys(db)).toHaveLength(0)
  })
})
