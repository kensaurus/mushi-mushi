/**
 * FILE: release-deploys-route.test.ts
 * PURPOSE: GET /v1/admin/releases/deploys through its real handler on an in-memory database: it reads
 *          only stored rows (no GitHub), scopes every read to the caller's project, names a read it
 *          could do without, and is registered before releases.ts's /:id route (api-loop) and
 *          forwarded by api.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1a000000-0000-4000-8000-0000000000d1'
const OTHER = '1a000000-0000-4000-8000-0000000000d2'
const SHA = '13856c5dced551d7e34428c88a8189b814414136'

const state = vi.hoisted(() => ({ db: null as unknown, failTable: null as string | null }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { message: err?.message ?? 'db' } }, 500),
  resolveOwnedProject: async () => ({ project: { id: P, name: 'App' } }),
}))

let app: Hono

beforeAll(async () => {
  app = new Hono()
  ;(await import('../../supabase/functions/api/routes/release-deploys.ts')).registerReleaseDeploysRoutes(app as never)
})

function seed(): FakeDb {
  const recent = new Date(Date.now() - 3_600_000).toISOString()
  const db = makeFakeDb({
    deploy_observations: [
      { id: 'o1', project_id: P, observed_at: recent, observed_commit: SHA, observed_version: '13856c5', source: 'github_deployment', environment: 'production', ok: true, target_id: 'production' },
      { id: 'o2', project_id: OTHER, observed_at: recent, observed_commit: 'eeeeeeeeee', observed_version: null, source: 'workflow_run', environment: 'production', ok: true, target_id: 'Deploy' },
    ],
    fix_attempts: [
      { id: 'f1', project_id: P, report_id: 'r1', pr_number: 12, pr_url: null, merged_at: recent, shipped_at: recent, live_at: recent, live_commit: SHA, merge_commit_sha: SHA, merged_via_pr_number: 1458, merged_via_pr_url: 'https://github.com/acme/app/pull/1458' },
      { id: 'f2', project_id: OTHER, report_id: 'r2', pr_number: 3, pr_url: null, merged_at: recent, shipped_at: null, live_at: null, live_commit: null, merge_commit_sha: null, merged_via_pr_number: null, merged_via_pr_url: null },
    ],
    reports: [
      { id: 'r1', project_id: P, title: 'Badge overlaps the menu', summary: null, status: 'verified', created_at: recent, app_version: '0.1.787', sentry_release: null },
      { id: 'r2', project_id: OTHER, title: 'Other app', summary: null, status: 'fixed', created_at: recent, app_version: '9.9.9', sentry_release: null },
    ],
    ci_jobs: [],
    release_trains: [],
    project_repos: [{ id: 'pr1', project_id: P, repo_url: 'https://github.com/acme/app', is_primary: true, created_at: '2026-01-01' }],
  })
  if (state.failTable) {
    const from = db.from.bind(db)
    ;(db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      if (t !== state.failTable) return from(t)
      const fail: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'gte', 'ilike', 'in', 'not', 'order', 'limit', 'maybeSingle']) fail[m] = () => fail
      fail.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: `${t}: timeout` } }).then(ok)
      return fail
    }
  }
  return db
}

beforeEach(() => {
  state.failTable = null
  state.db = seed()
})

async function get() {
  const res = await app.request('/v1/admin/releases/deploys')
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: Record<string, any> } }
}

describe('GET /v1/admin/releases/deploys', () => {
  it('answers what is live, the deploy, and the fix it carried, for this project only', async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    const d = body.data
    expect(d.live).toMatchObject({ commit: SHA, version: null })
    expect(d.seenInApp).toMatchObject({ version: '0.1.787', seenIn: 'report' })
    expect(d.deploys).toHaveLength(1)
    expect(d.deploys[0]).toMatchObject({ commit: SHA, ok: true, prNumber: 1458 })
    expect(d.deploys[0].fixes).toEqual([expect.objectContaining({ reportId: 'r1', state: 'confirmed', title: 'Badge overlaps the menu' })])
    expect(d.notLiveYet).toEqual([])
    expect(d.repoUrl).toBe('https://github.com/acme/app')
    expect(JSON.stringify(d)).not.toMatch(/eeeeeeeeee|Other app|9\.9\.9/)
    expect(d.unread).toEqual([])
  })

  it('a failed read it can do without is named, not shown as nothing', async () => {
    state.failTable = 'ci_jobs'
    state.db = seed()
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data.unread).toEqual(['failed deploy runs'])
  })

  it("shows a failed deploy on the repo's own default branch, and says when it could not read which branch that is", async () => {
    const at = new Date(Date.now() - 1_800_000).toISOString()
    const failed = (over: Record<string, unknown>) => ({ project_id: P, repo: 'acme/app', run_id: 9, run_attempt: 1, workflow_name: 'Deploy', job_name: 'Deploy', event: 'push', head_branch: 'trunk', head_sha: 'f'.repeat(40), status: 'completed', conclusion: 'failure', gh_created_at: at, completed_at: at, html_url: null, ...over })
    const withRuns = () => {
      const db = seed()
      db.table('project_repos')[0]!.default_branch = 'trunk'
      db.table('ci_jobs').push(failed({}), failed({ run_id: 10, repo: 'acme/other', head_sha: 'e'.repeat(40) }))
      return db
    }
    state.db = withRuns()
    const ok = (await get()).body.data
    expect(ok.deploys.filter((d: { ok: boolean }) => !d.ok).map((d: { commit: string }) => d.commit)).toEqual(['f'.repeat(40)])
    expect(ok.unread).toEqual([])

    state.failTable = 'project_repos'
    state.db = withRuns()
    expect((await get()).body.data.unread).toEqual(['failed deploy runs'])
  })

  it('a failed deploy read is an error, never an empty timeline', async () => {
    state.failTable = 'deploy_observations'
    state.db = seed()
    const { status, body } = await get()
    expect(status).toBe(500)
    expect(body.ok).toBe(false)
  })

  it('is registered before releases.ts in api-loop and forwarded by api', () => {
    const FN = resolve(__dirname, '../../supabase/functions')
    const loop = readFileSync(resolve(FN, 'api-loop/index.ts'), 'utf8')
    expect(loop.indexOf('registerReleaseDeploysRoutes(app)')).toBeGreaterThan(-1)
    expect(loop.indexOf('registerReleaseDeploysRoutes(app)')).toBeLessThan(loop.indexOf('registerReleasesRoutes(app)'))
    expect(readFileSync(resolve(FN, 'api/index.ts'), 'utf8')).toContain("'/v1/admin/releases/deploys',")
    // Pages never call GitHub on load (fix-live.ts): the route reads stored rows only.
    expect(readFileSync(resolve(FN, 'api/routes/release-deploys.ts'), 'utf8')).not.toMatch(/github\.ts|ghFetch|api\.github\.com/)
  })
})

describe('GET /v1/admin/releases/deploys for an app with no live site', () => {
  it('lists merged fixes as done, never as not live yet (Home: "Fixes merged (no live site)")', async () => {
    const db = seed()
    db.table('projects').push({ id: P, name: 'App', no_live_site: true })
    db.table('fix_attempts').push({ id: 'f3', project_id: P, report_id: 'r1', pr_number: 7, pr_url: null, merged_at: new Date().toISOString(), shipped_at: null, live_at: null, live_commit: null, merge_commit_sha: null, merged_via_pr_number: null, merged_via_pr_url: null })
    state.db = db
    const { body } = await get()
    expect(body.data.noLiveSite).toBe(true)
    expect(body.data.notLiveYet).toEqual([])
  })
})
