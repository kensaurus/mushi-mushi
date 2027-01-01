/**
 * POST /v1/admin/projects/:id/patch-runs and .../read: a saved Cursor account works on a public repo
 * it cannot see and hands back files. Nothing starts on a private repo, on a paused app, or on an
 * account its owner kept for themselves when an agent asks; and no other agent of the account is read.
 */
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'u1'); await next() } }))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({ projectOrgRow: async () => ({ data: { organization_id: 'o1' }, error: null }) }))
vi.mock('../../supabase/functions/_shared/skill-audit-steps-db.ts', () => ({ auditKeyState: vi.fn(), auditRepo: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ callerCanAccessProject: vi.fn() }))

import { PATCH_FILE_MAX, registerPatchRunRoutes, type PatchRunDeps } from '../../supabase/functions/api/routes/patch-runs.ts'

const P = '10000000-0000-4000-8000-000000000001'
const KEY = '10000000-0000-4000-8000-000000000002'
const START = { cursorKeyId: KEY, name: 'bl-12', model: 'grok-4.7?reasoning_effort=high', task: 'Repair row BL-12.' }
const S3 = 'https://cloud-agent-artifacts.s3.us-east-1.amazonaws.com/x?sig=1'

function setup(o: { spendDown?: boolean; agent?: boolean; isPublic?: boolean; paused?: boolean; dirty?: boolean; role?: string; conflict?: boolean; size?: number; address?: string; limited?: boolean } = {}) {
  const calls: Array<{ url: string; method: string; auth: string | null; body: any }> = []
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
  const cursorFetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', auth: new Headers(init.headers).get('authorization'), body: init.body ? JSON.parse(String(init.body)) : null })
    const at = url.replace('https://api.cursor.com', '')
    if (init.method === 'POST') return o.conflict ? json({ error: { code: 'agent_id_conflict', message: 'exists' } }, 409) : json({ agent: { id: 'bc-x' }, run: { id: 'run-1', status: 'CREATING' } }, 201)
    if (at.includes('/artifacts/download')) return json({ url: o.address ?? S3 })
    if (at.endsWith('/artifacts')) return json({ items: [{ path: 'artifacts/change.patch', sizeBytes: o.size ?? 20 }] })
    if (at.includes('/runs/')) return json({ id: 'run-1', status: 'FINISHED', result: 'done' })
    if (url === S3) return new Response('diff --git a b')
    return json({ id: 'bc-x', latestRunId: 'run-1' })
  }) as unknown as typeof fetch
  const audits: unknown[][] = []
  const deps = {
    getServiceClient: () => ({}), access: async () => ({ allowed: true, role: o.role ?? 'member' }),
    keyState: async () => ({ active: true, spendDown: o.spendDown ?? true }), keyById: vi.fn(async () => ({ ok: true, apiKey: 'crsr_secret', keyId: KEY })),
    repo: async () => ({ url: 'https://github.com/o/r', installationId: null, uncovered: [] }), safety: async () => (o.paused ? { allowed: false, code: 'PROJECT_PAUSED', reason: 'Paused.' } : { allowed: true }),
    noAgent: async () => (o.dirty ? { reason: 'A person must clean this repo first.' } : null),
    rateLimit: async () => ({ allowed: !o.limited }), logAudit: async (...a: unknown[]) => { audits.push(a) }, isAgentAccount: () => o.agent ?? false, isPublic: async () => o.isPublic ?? true, cursorFetch,
  } as unknown as PatchRunDeps
  const app = new Hono()
  registerPatchRunRoutes(app as never, deps)
  const post = async (path: string, body: unknown) => { const r = await app.request(`/v1/admin/projects/${P}/patch-runs${path}`, { method: 'POST', body: JSON.stringify(body) }); const text = await r.text(); return { status: r.status, text, ...(JSON.parse(text) as { data?: any; error?: { code: string } }) } }
  return { calls, audits, deps, start: (b = {}) => post('', { ...START, ...b }), read: (b = {}) => post('/read', { cursorKeyId: KEY, name: 'bl-12', ...b }) }
}

describe('starting a run', () => {
  it('starts an agent with no repo, no pull request and no secret, and tells it to hand back files', async () => {
    const s = setup()
    expect(await s.start()).toMatchObject({ status: 201, data: { name: 'bl-12', status: 'working', reused: false } })
    const body = s.calls[0].body
    expect(body).toMatchObject({ autoCreatePR: false, model: { id: 'grok-4.7', params: [{ id: 'reasoning_effort', value: 'high' }] } })
    for (const k of ['repos', 'env', 'envVars', 'mcpServers']) expect(body).not.toHaveProperty(k)
    expect(body.prompt.text).toContain('Clone https://github.com/o/r')
    expect(body.prompt.text).toContain('do not push')
    expect(JSON.stringify(s.audits)).not.toContain('crsr_secret')
  })

  it.each([
    ['a private repo', { isPublic: false }, 'REPO_NOT_PUBLIC', 409],
    ['a paused app', { paused: true }, 'PROJECT_PAUSED', 409],
    ['a repo a person must clean first', { dirty: true }, 'REPO_NEEDS_A_PERSON', 409],
    ['a viewer', { role: 'viewer' }, 'FORBIDDEN', 403],
    ['an agent naming an account its owner kept', { spendDown: false, agent: true }, 'ACCOUNT_CANNOT_PAY', 409],
    ['too many in an hour', { limited: true }, 'RATE_LIMITED', 429],
  ])('asks Cursor for nothing for %s', async (_n, o, code, status) => {
    const s = setup(o)
    expect(await s.start()).toMatchObject({ status, error: { code } })
    expect(s.calls).toEqual([])
  })

  it('lets a person name an account with spend-down off, and holds the caps of the model', async () => {
    const s = setup({ spendDown: false })
    expect((await s.start()).status).toBe(201)
    expect(s.deps.keyById).toHaveBeenCalledWith(expect.anything(), KEY, 'o1', { projectId: P, newWork: { model: START.model } })
  })

  it('gives the same name the same agent, and another name another one', async () => {
    const s = setup({ conflict: true })
    expect((await s.start()).data.reused).toBe(true)
    await s.start()
    await s.start({ name: 'bl-13' })
    const ids = s.calls.map((x) => x.body.agentId)
    expect(ids[0]).toBe(ids[1])
    expect(ids[2]).not.toBe(ids[0])
  })
})

describe('reading a run', () => {
  it('answers the saved file, and never sends the key to the storage address', async () => {
    const s = setup()
    const r = await s.read({ file: 'artifacts/change.patch' })
    expect(r.data).toMatchObject({ status: 'completed', result: 'done', text: 'diff --git a b' })
    expect(s.calls.find((x) => x.url === S3)?.auth).toBeNull()
    expect(r.text).not.toContain('crsr_secret')
  })

  it('ignores an agent id a caller sends', async () => {
    const s = setup()
    await s.read({ agentId: 'bc-of-somebody' })
    expect(s.calls.length).toBeGreaterThan(0)
    expect(s.calls.every((x) => !x.url.includes('bc-of-somebody'))).toBe(true)
  })

  it('refuses a huge file, an unknown one, and an address that is not storage', async () => {
    expect((await setup({ size: PATCH_FILE_MAX + 1 }).read({ file: 'artifacts/change.patch' })).status).toBe(413)
    expect((await setup().read({ file: 'artifacts/other' })).status).toBe(404)
    expect((await setup({ address: 'https://127.0.0.1/x' }).read({ file: 'artifacts/change.patch' })).status).toBe(502)
  })
})
