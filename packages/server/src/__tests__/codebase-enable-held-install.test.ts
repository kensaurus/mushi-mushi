/**
 * `POST /v1/admin/projects/:id/codebase/enable`. REGRESSION (2027-01-01): the console sends back the GitHub App
 * installation the app already holds, and the route refused it as unverified, so code indexing could not be
 * switched on. An installation that is new to this app and repository stays refused (github-install-trust.ts).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const S = '../../supabase/functions'
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: vi.fn(), callerProjectIds: vi.fn(), resolveOwnedProject: vi.fn(),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ platformGithubTokenFor: async () => null, resolveProjectGithubToken: async () => 'token' }))
vi.mock('../../supabase/functions/_shared/github-branch.ts', () => ({ resolveBranchForConnect: async () => ({ branch: 'main' }) }))
vi.mock('../../supabase/functions/_shared/settings-secrets.ts', () => ({ dereferenceMaybeVault: async () => 'stored', storeSettingsSecret: async () => 'vault://1' }))

interface Repo { id: string; repo_url: string; github_app_installation_id: number | null; reconnect_needed_at: string | null }
let repos: Repo[] = []
let saved: Array<Record<string, unknown>> = []

const db = {
  from(table: string) {
    const eq: Record<string, unknown> = {}
    const row = () => (table === 'project_repos' ? repos.find((r) => r.repo_url === eq.repo_url) ?? null : {})
    const chain = {
      select: () => chain,
      eq: (k: string, v: unknown) => { eq[k] = v; return chain },
      maybeSingle: async () => ({ data: row(), error: null }),
      update: (v: Record<string, unknown>) => { if (table === 'project_repos') saved.push(v); return chain },
      insert: (v: Record<string, unknown>) => { saved.push(v); return chain },
      then: (done: (r: { data: null; error: null }) => unknown) => Promise.resolve({ data: null, error: null }).then(done),
    }
    return chain
  },
}

type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerProjectCodebaseRoutes } = await import(`${S}/api/routes/project-codebase.ts`)
  const none = () => {}
  registerProjectCodebaseRoutes({ get: none, put: none, patch: none, delete: none, post: (p: string, ...h: Handler[]) => { if (p.endsWith('/codebase/enable')) handler = h.at(-1)! } } as never)
})

beforeEach(() => {
  saved = []
  repos = [{ id: 'r1', repo_url: 'https://github.com/acme/shop', github_app_installation_id: 42, reconnect_needed_at: null }]
  vi.stubGlobal('fetch', async () => new Response('{}'))
})

const enable = async (body: Record<string, unknown>) =>
  (await handler({
    req: { param: () => 'p1', json: async () => body },
    get: () => 'user-a',
    json: (b: unknown, status = 200) => ({ b, status }),
  })) as { b: { ok: boolean; error?: { code: string } }; status: number }

describe('switching code indexing on', () => {
  it('takes the installation this app already holds for this repository, and keeps it', async () => {
    const r = await enable({ repo_url: 'https://github.com/acme/shop', installation_id: '42', path_globs: ['src/**'] })
    expect(r).toMatchObject({ status: 200, b: { ok: true } })
    expect(saved).toEqual([expect.objectContaining({ github_app_installation_id: 42, indexing_enabled: true, path_globs: ['src/**'] })])
  })

  it.each([
    ['another installation', { repo_url: 'https://github.com/acme/shop', installation_id: '43' }, {}],
    ['the same installation for another repository', { repo_url: 'https://github.com/acme/other', installation_id: '42' }, {}],
    ['a connection that has to be made again', { repo_url: 'https://github.com/acme/shop', installation_id: '42' }, { reconnect_needed_at: '2026-12-30' }],
    ['a repository without an installation', { repo_url: 'https://github.com/acme/shop', installation_id: '42' }, { github_app_installation_id: null }],
  ])('still refuses %s and saves nothing', async (_what, body, change) => {
    Object.assign(repos[0]!, change)
    expect(await enable(body)).toMatchObject({ status: 400, b: { error: { code: 'INSTALLATION_UNVERIFIED' } } })
    expect(saved).toEqual([])
  })
})
