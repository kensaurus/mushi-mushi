/**
 * "Use the same GitHub access as <app>" (api/routes/github-share.ts): only an
 * access that can really be given is offered, a refused read is never "no
 * repo", and a shared token is the access the next call uses.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const [HERE, OTHER, ROW] = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003']
let db: ReturnType<typeof makeFakeDb>

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'u1'); await next() },
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  mintInstallationToken: async () => 'app-token',
  parseGithubRepoUrl: (u: string | null) => { const m = /github\.com\/([^/]+)\/([^/]+)/.exec(u ?? ''); return m ? { owner: m[1], repo: m[2] } : null },
}))
vi.mock('../../supabase/functions/_shared/settings-secrets.ts', () => ({
  dereferenceMaybeVault: async (_db: unknown, ref: string | null) => (ref ? 'stored-token' : null),
  storeSettingsSecret: async () => 'vault://copied',
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
  callerCanAccessProjects: async (_c: unknown, _d: unknown, _u: string, ids: string[]) => new Map(ids.map((id) => [id, { allowed: true, role: 'owner' }])),
  enumerateAccessibleProjectIds: async () => [HERE, OTHER],
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
}))
import { registerGithubShareRoutes } from '../../supabase/functions/api/routes/github-share.ts'

interface Setup { rowHere?: boolean; otherApp?: boolean; otherToken?: boolean; failRead?: string; failWrite?: string }
function setup(o: Setup = {}) {
  const repos: Array<Record<string, unknown>> = []
  if (o.rowHere ?? true) repos.push({ id: ROW, project_id: HERE, repo_url: 'https://github.com/o/r', is_primary: true, github_app_installation_id: 11 })
  if (o.otherApp) repos.push({ id: 'r2', project_id: OTHER, repo_url: 'https://github.com/o/r2', is_primary: true, github_app_installation_id: 22 })
  db = makeFakeDb(
    {
      project_repos: repos as never,
      project_settings: [
        { project_id: HERE, github_repo_url: 'https://github.com/o/r', github_installation_token_ref: null },
        { project_id: OTHER, github_repo_url: null, github_installation_token_ref: o.otherToken ? 'vault://theirs' : null },
      ],
      projects: [{ id: OTHER, name: 'Plant shop' }],
      integration_health_history: [],
    },
    {
      failRead: (t) => (t === o.failRead ? 'the read was refused' : null),
      failWrite: (t, op) => (t === o.failWrite && op === 'update' ? 'the write was refused' : null),
    },
  )
  const app = new Hono()
  registerGithubShareRoutes(app as never)
  const send = async (path: string, body?: unknown) => {
    const r = await app.request(`/v1/admin/projects/${HERE}/github/${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : {})
    return { status: r.status, ...((await r.json()) as { data?: Record<string, unknown>; error?: { code: string } }) }
  }
  return { offer: () => send('share-candidates'), share: () => send('share-from', { sourceProjectId: OTHER }) }
}
const rowHere = async () => (await db.from('project_repos').select('*').eq('id', ROW).maybeSingle()).data as Record<string, unknown>
const settingsHere = async () => (await db.from('project_settings').select('*').eq('project_id', HERE).maybeSingle()).data as Record<string, unknown>

beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) =>
    new Response(JSON.stringify(url.includes('/installation/repositories') ? { repositories: [{ full_name: 'o/r' }] } : { permissions: { push: true } }), { status: 200 }))
})
afterEach(() => vi.unstubAllGlobals())

describe('sharing GitHub access', () => {
  it('offers only what the press can give: no App installation without a repo row to write it to', async () => {
    expect((await setup({ rowHere: false, otherApp: true }).offer()).data).toEqual({ repo: 'o/r', candidate: null })
    expect((await setup({ rowHere: false, otherApp: true, otherToken: true }).offer()).data).toMatchObject({ candidate: { via: 'token' } })
    expect((await setup({ otherApp: true }).offer()).data).toMatchObject({ candidate: { name: 'Plant shop', via: 'app' } })
  })

  it.each(['project_repos', 'project_settings', 'projects'])('says so when %s cannot be read, and changes nothing', async (failRead) => {
    const s = setup({ otherToken: true, failRead })
    expect(await s.offer()).toMatchObject({ status: 500, error: { code: 'DB_ERROR' } })
    expect(await s.share()).toMatchObject({ status: 500, error: { code: 'DB_ERROR' } })
  })

  it('a shared token is used from then on: the old App installation leaves the repo row', async () => {
    const s = setup({ otherToken: true })
    expect(await s.share()).toMatchObject({ status: 200, data: { via: 'token', probe: { status: 'ok' } } })
    expect((await settingsHere()).github_installation_token_ref).toBe('vault://copied')
    expect((await rowHere()).github_app_installation_id).toBeNull()
  })

  it('does not say it is done when the old installation could not be taken off', async () => {
    expect(await setup({ otherToken: true, failWrite: 'project_repos' }).share()).toMatchObject({ status: 500, error: { code: 'DB_ERROR' } })
  })

  it('a shared App installation takes the place of the old one', async () => {
    expect(await setup({ otherApp: true }).share()).toMatchObject({ status: 200, data: { via: 'app' } })
    expect((await rowHere()).github_app_installation_id).toBe(22)
  })
})
