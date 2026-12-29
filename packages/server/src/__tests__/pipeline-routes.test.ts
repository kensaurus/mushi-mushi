/**
 * FILE: pipeline-routes.test.ts
 * PURPOSE: The console pipeline routes (api/routes/pipeline.ts, served by
 *          api-ext) through the real handlers on an in-memory database:
 *            - GET /v1/admin/pipeline: one app or every app the caller can
 *              open; a queued PR that is red on its own head is a CI problem;
 *              intake rejects read "not recorded" (null), never 0;
 *            - POST /v1/admin/pipeline/actions: viewers and other teams are
 *              refused per item; close and remove need a reason, kept as a
 *              team note on the report; a conflict agent is refused once the
 *              PR used both, and with no cloud agent possible says a
 *              person resolves it on GitHub; CI repair and fix-first
 *              follow-ups go to the cloud agent when it can run, else to
 *              the local mushi work lanes (or say why neither can); train
 *              retry says honestly when no train could leave.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { fakeElapsed } from './__stubs__/fake-clock.ts'
import { fetchFailingCheckNames } from '../../supabase/functions/_shared/github.ts'

const state = vi.hoisted(() => ({
  db: null as unknown,
  accessible: [] as string[],
  roles: {} as Record<string, string>,
  query: {} as Record<string, string>,
  enqueue: { queued: false, reason: 'followups_off' } as { queued: boolean; reason?: string; error?: string },
  followupsOn: false,
  finalized: [] as string[],
  folds: [] as Array<{ number: number; url: string } | null>,
  failingNames: null as Set<string> | null,
}))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({}))
vi.mock('../../supabase/functions/_shared/fix-closed-unmerged.ts', () => ({
  finalizeFixClosedUnmerged: async (_db: unknown, a: { id: string }, meta?: { findFold?: () => Promise<{ number: number; url: string } | null> }) => {
    state.finalized.push(a.id)
    // The real finalize asks findFold and records "folded" (ADR 0124) when it answers.
    const fold = meta?.findFold ? await meta.findFold() : null
    state.folds.push(fold)
    return fold ? { justClosed: true, reportStatus: 'fixing', foldedInto: fold } : { justClosed: true, reportStatus: 'classified' }
  },
}))
vi.mock('../../supabase/functions/_shared/review-followup-db.ts', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  enqueueReviewFollowup: async () => state.enqueue,
  followupsEnabledForProject: async () => ({ enabled: state.followupsOn, enabledAt: null }),
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  enumerateAccessibleProjectIds: async () => state.accessible,
  userCanAccessProject: async (_db: unknown, _user: string, projectId: string) => ({
    allowed: state.accessible.includes(projectId),
    role: state.accessible.includes(projectId) ? (state.roles[projectId] ?? 'member') : null,
  }),
}))

let routes: typeof import('../../supabase/functions/api/routes/pipeline.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/pipeline.ts')
})

const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'
const F1 = '3000000a-0000-4000-8000-000000000000'
const F2 = '3000000b-0000-4000-8000-000000000000'
const F3 = '3000000c-0000-4000-8000-000000000000'
const NOW = new Date('2026-10-26T12:00:00Z')

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown> | null; error?: { code: string; message?: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  async call(method: string, path: string, body?: unknown, params: Record<string, string> = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: 'u1' }
    const c = {
      req: { json: async () => body ?? {}, param: (k: string) => params[k], header: () => undefined, query: (k: string) => state.query[k] },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

const attempt = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  project_id: P1,
  report_id: `r-${id}`,
  status: 'completed',
  agent: 'cursor_cloud',
  branch: 'mushi/fix',
  branch_name: 'mushi/fix',
  // Ids differ in their 8th character; the last one is always 0, which gave every PR one address.
  pr_url: `https://github.com/kensaurus/glot.it/pull/${parseInt(id.slice(7, 8), 16)}`,
  pr_number: 1,
  pr_state: 'open',
  commit_sha: `head-${id}`,
  check_run_conclusion: 'failure',
  error: null,
  summary: 'Fix',
  created_at: '2026-10-23T00:00:00Z',
  completed_at: '2026-10-23T00:10:00Z',
  merged_at: null,
  repo_id: null,
  ...over,
})

function setup(over: Record<string, unknown> = {}) {
  const calls: string[] = []
  const deps = {
    token: async () => 'gh-token',
    pullHead: async () => ({ headSha: 'live-head', draft: false, state: 'open', merged: false }),
    updateBranch: async (_t: string, _r: unknown, n: number, head: string | null) => {
      calls.push(`update:${n}:${head}`)
      return true
    },
    markReady: async () => ({ ok: true, alreadyReady: false }),
    closePull: async (_t: string, _r: unknown, n: number) => {
      calls.push(`close:${n}`)
      return true
    },
    commentOnPull: async (_t: string, _r: unknown, n: number, body: string) => {
      calls.push(`comment:${n}:${body}`)
      return true
    },
    runQueue: async (p: string) => {
      calls.push(`run:${p}`)
      return true
    },
    now: () => NOW,
    failingCheckNames: async () => state.failingNames,
    ...over,
  }
  const db: FakeDb = makeFakeDb({
    projects: [
      { id: P1, name: 'glot.it', owner_id: 'owner-1', organization_id: 'org-1' },
      { id: P2, name: 'yen-yen', owner_id: 'owner-2', organization_id: 'org-1' },
    ],
    reports: [
      { id: `r-${F1}`, project_id: P1, status: 'fixing', title: 'Badge clipped', summary: null, description: null, created_at: '2026-10-22T00:00:00Z', processing_error: null },
      { id: 'r-new', project_id: P1, status: 'new', lane: 'bug', title: 'Crash on start', summary: null, description: null, created_at: '2026-10-26T09:00:00Z', processing_error: null },
      // A machine guess (ADR 0075 §7) is on the Signals tab, never in the pipeline's report stages.
      { id: 'r-guess', project_id: P1, status: 'new', lane: 'signal', title: 'Guess', summary: null, description: null, created_at: '2026-10-26T09:00:00Z', processing_error: null },
    ],
    fix_attempts: [attempt(F1), attempt(F2, { pr_state: 'draft', check_run_conclusion: null, commit_sha: null }), attempt(F3, { project_id: P2 })],
    fix_reviews: [
      { fix_attempt_id: F2, status: 'completed', verdict: 'merge', summary: 'Good', findings: [], error: null, head_sha: null, completed_at: '2026-10-23T01:00:00Z', created_at: '2026-10-23T00:20:00Z', id: 'rv2', project_id: P1, report_id: `r-${F2}` },
      { fix_attempt_id: F1, status: 'completed', verdict: 'merge', summary: 'Good', findings: [], error: null, head_sha: `head-${F1}`, completed_at: '2026-10-23T01:00:00Z', created_at: '2026-10-23T00:20:00Z', id: 'rv1', project_id: P1, report_id: `r-${F1}` },
    ],
    fix_merge_queue: [
      { id: 'q1', fix_attempt_id: F1, project_id: P1, repo: 'kensaurus/glot.it', pr_number: 1, state: 'queued', detail: 'Approved; waits for the next release train.', queued_at: '2026-10-23T02:00:00Z', agent_started_at: null, conflict_agents: 0 },
      { id: 'q3', fix_attempt_id: F3, project_id: P2, repo: 'kensaurus/yen-yen', pr_number: 3, state: 'resolving', detail: 'Conflicts with the base branch.', queued_at: '2026-10-23T02:00:00Z', agent_started_at: '2026-10-24T00:00:00Z', conflict_agents: 2 },
    ],
    ci_jobs: [
      { project_id: P1, head_sha: `head-${F1}`, job_id: 1, job_name: 'Build & Test', workflow_name: 'CI', run_id: 1, run_attempt: 1, repo: 'kensaurus/glot.it', status: 'completed', conclusion: 'failure', ci_kind: 'code_failure', infra: false, gh_created_at: '2026-10-23T00:30:00Z', steps: [] },
    ],
    release_trains: [
      { id: 't1', project_id: P1, repo: 'kensaurus/glot.it', pr_number: 900, state: 'failed', members: [{ prNumber: 1 }], attempt: 1, detail: 'CI failed: Build & Test.', created_at: '2026-10-26T10:00:00Z', merged_at: null },
    ],
    project_settings: [
      { project_id: P1, train_interval_minutes: 360, autofix_enabled: true },
      { project_id: P2, autofix_enabled: false },
    ],
    organization_members: [{ organization_id: 'org-1', user_id: 'owner-1', role: 'owner' }],
    byok_keys: [
      { id: 'k1', provider_slug: 'cursor', project_id: null, organization_id: null, owner_user_id: 'owner-1', status: 'disabled', spend_down_enabled: false, exhausted_until: null },
      { id: 'k2', provider_slug: 'anthropic', project_id: P1, organization_id: null, owner_user_id: null, status: 'active', spend_down_enabled: false, exhausted_until: null },
    ],
    fix_dispatch_jobs: [],
    report_ingest_rejections: [
      { project_id: P1, day: '2026-10-26', stage: 'submission', reason: 'fingerprintHash:invalid_string', sdk_package: '@mushi-mushi/react-native', count: 4, last_at: '2026-10-26T07:00:00Z' },
      { project_id: P2, day: '2026-10-24', stage: 'body', reason: 'description:too_small', sdk_package: '', count: 1, last_at: '2026-10-24T07:00:00Z' },
    ],
    deploy_observations: [],
    fix_events: [
      { fix_attempt_id: F1, at: '2026-10-25T08:00:00Z', label: 'Release train: CI failed' },
      { fix_attempt_id: F1, at: '2026-10-26T09:00:00Z', label: 'CI finished: failed' },
      { fix_attempt_id: F1, at: '2026-10-20T09:00:00Z', label: 'Too old to read' },
    ],
    fix_review_followups: [],
    report_comments: [],
  })
  state.db = db
  state.accessible = [P1, P2]
  state.roles = {}
  state.query = {}
  state.finalized = []
  state.folds = []
  state.enqueue = { queued: false, reason: 'followups_off' }
  state.followupsOn = false
  state.failingNames = null
  const app = new FakeApp()
  routes.registerPipelineRoutes(app as never, deps as never)
  return { app, db, calls }
}

type Stage = { id: string; count: number; stuck: number; groups: Array<{ id: string; label: string; items: Array<{ id: string; failingChecks: string[]; title: string; lastEventAt: string | null; lastEventLabel: string | null }> }> }

describe('GET /v1/admin/pipeline', () => {
  it('reads one app: the red queued PR is a CI problem, the draft never ran CI, the new report waits', async () => {
    const { app } = setup()
    state.query = { projectId: P1 }
    const res = await app.call('GET', '/v1/admin/pipeline')
    expect(res.status).toBe(200)
    const data = res.body.data as { stages: Stage[]; trains: Array<{ repo: string; failed: number }>; intake: unknown; projects: Array<{ name: string }> }
    const byId = Object.fromEntries(data.stages.map((s) => [s.id, s]))
    const ci = byId.ci.groups.find((g) => g.id === 'ci_red_queued')!
    expect(ci.label).toBe('1 PR: their own tests fail, yet they wait to merge with others')
    expect(ci.items[0]).toMatchObject({ id: F1, failingChecks: ['Build & Test'], title: 'Badge clipped', lastEventAt: '2026-10-26T09:00:00Z', lastEventLabel: 'CI finished: failed' })
    // Auto-fix on, the only Cursor key off: a red group first in Fix PR.
    expect(byId.pr.groups.map((g) => g.id)).toEqual(['autofix_no_agent', 'draft_no_ci'])
    expect(byId.pr.groups[0].label).toBe('1 app: auto-fix is on but has no Cursor key to start fixes; no fix started in the last 2 days')
    const d = (res.body.data as { dispatchers: Array<{ name: string; opener: string; server: { agentKeys: number; offKeys: number } }> }).dispatchers
    expect(d).toEqual([expect.objectContaining({ name: 'glot.it', opener: 'server', server: expect.objectContaining({ agentKeys: 0, offKeys: 1 }) })])
    expect(byId.reported.groups.map((g) => g.id)).toEqual(['intake_rejected', 'triage_slow'])
    expect(byId.reported.groups[0].label).toBe('The server refused 4 reports in 7 days')
    // P2's PR is not in this app's picture.
    expect(byId.train.count).toBe(0)
    expect(data.trains).toMatchObject([{ repo: 'kensaurus/glot.it', failed: 1 }])
    // P2's rejections are another app's; counting began on 10-24.
    expect(data.intake).toEqual({
      since: '2026-10-24',
      apps: [{ projectId: P1, rejected: 4, byReason: [{ reason: 'fingerprintHash:invalid_string', count: 4 }], sdkPackages: ['@mushi-mushi/react-native'], lastAt: '2026-10-26T07:00:00Z' }],
    })
    expect(data.projects.map((p) => p.name)).toEqual(['glot.it'])
  })

  it('all apps: every app the caller can open, including a conflict row that used both agents', async () => {
    const { app } = setup()
    const res = await app.call('GET', '/v1/admin/pipeline')
    const stages = (res.body.data as { stages: Stage[] }).stages
    const train = stages.find((s) => s.id === 'train')!
    expect(train.groups.map((g) => g.id)).toEqual(['conflict_capped'])
    expect(train.stuck).toBe(1)
  })

  it('intake reads "not recorded" (null) while nothing was ever counted', async () => {
    const { app, db } = setup()
    db.table('report_ingest_rejections').length = 0
    state.query = { projectId: P1 }
    const res = await app.call('GET', '/v1/admin/pipeline')
    expect((res.body.data as { intake: unknown }).intake).toBeNull()
  })

  it('an app the caller cannot open is a 404', async () => {
    const { app } = setup()
    state.accessible = [P2]
    state.query = { projectId: P1 }
    expect((await app.call('GET', '/v1/admin/pipeline')).status).toBe(404)
  })

  it('a quiet app keeps its newest deploy beside a busy one (the read stopped at 500 rows, in no order)', async () => {
    const { app, db } = setup()
    db.table('fix_attempts').length = 0
    const row = (project_id: string, observed_at: string) => ({ project_id, observed_at, observed_version: null, observed_commit: 'abcdef1234', source: 'workflow_run', environment: 'production', ok: true })
    const busy = Array.from({ length: 600 }, (_, i) => row(P1, new Date(NOW.getTime() - (i + 1) * 60_000).toISOString()))
    const quietAt = new Date(NOW.getTime() - 3_600_000).toISOString()
    db.table('deploy_observations').push(...busy.reverse(), row(P2, quietAt))
    const res = await app.call('GET', '/v1/admin/pipeline')
    const projects = (res.body.data as { projects: Array<{ id: string; lastDeploy: { at: string } | null }> }).projects
    expect(projects.find((p) => p.id === P2)?.lastDeploy?.at).toBe(quietAt)
    expect(projects.find((p) => p.id === P1)?.lastDeploy?.at).toBe(new Date(NOW.getTime() - 60_000).toISOString())
  })

  // F4 (user-walk 2026-12-06): a local app the owner marked "No live site" showed
  // "3 Merged, not deployed yet" in its release stations. Its shape: three completed fixes,
  // PRs merged, CI green, reports fixed, no deploy ever recorded.
  const mergedNoDeploy = (id: string) =>
    attempt(id, { pr_state: 'merged', check_run_conclusion: 'success', merged_at: '2026-10-26T08:00:00Z', completed_at: '2026-10-26T07:00:00Z' })
  type StationRow = { id: string; label: string; count: number; stuck: number }

  it('an app with no live site: merged is the end, never "not deployed yet" (F4)', async () => {
    const { app, db } = setup()
    db.table('fix_attempts').length = 0
    db.table('fix_attempts').push(mergedNoDeploy(F1), mergedNoDeploy(F2), { ...mergedNoDeploy(F3), project_id: P1 })
    ;(db.table('projects') as Array<Record<string, unknown>>).find((p) => p.id === P1)!.no_live_site = true
    state.query = { projectId: P1 }
    const res = await app.call('GET', '/v1/admin/pipeline')
    const data = res.body.data as { stations?: StationRow[]; noLiveSite?: boolean }
    expect(data.noLiveSite).toBe(true)
    expect(data.stations?.map((s) => s.id)).toEqual(['waiting', 'fix', 'ci', 'train', 'merged'])
    const merged = data.stations!.find((s) => s.id === 'merged')!
    expect(merged).toMatchObject({ label: 'Fixes merged (no live site)', count: 3, stuck: 0 })
    expect(data.stations!.map((s) => s.label)).not.toContain('Merged, not deployed yet')
  })

  it('an app with a live site still waits for its deploy; all apps need every app to say "no live site"', async () => {
    const { app, db } = setup()
    db.table('fix_attempts').length = 0
    db.table('fix_attempts').push(mergedNoDeploy(F1), { ...mergedNoDeploy(F3), project_id: P2 })
    state.query = { projectId: P1 }
    const one = (await app.call('GET', '/v1/admin/pipeline')).body.data as { stations?: StationRow[]; noLiveSite?: boolean }
    expect(one.noLiveSite).toBe(false)
    expect(one.stations?.find((s) => s.id === 'merged')).toMatchObject({ label: 'Merged, not deployed yet', count: 1 })
    expect(one.stations?.map((s) => s.id)).toContain('deployed')
    // P1 has no live site, P2 has one: across both apps the deploy step stays.
    ;(db.table('projects') as Array<Record<string, unknown>>).find((p) => p.id === P1)!.no_live_site = true
    state.query = {}
    const all = (await app.call('GET', '/v1/admin/pipeline')).body.data as { stations?: StationRow[]; noLiveSite?: boolean }
    expect(all.noLiveSite).toBe(false)
    expect(all.stations?.find((s) => s.id === 'merged')).toMatchObject({ label: 'Merged, not deployed yet', count: 2 })
  })
})

describe('POST /v1/admin/pipeline/actions', () => {
  it('rejects an unknown action and too many ids', async () => {
    const { app } = setup()
    expect((await app.call('POST', '/v1/admin/pipeline/actions', { action: 'merge_now', fixIds: [F1] })).status).toBe(400)
    const many = Array.from({ length: 11 }, (_, i) => `3000000a-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect((await app.call('POST', '/v1/admin/pipeline/actions', { action: 'mark_ready', fixIds: many })).status).toBe(400)
  })

  it('"Mark ready" says what it did and promises no CI run (BL-408)', async () => {
    const { app } = setup()
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'mark_ready', fixIds: [F1] })
    expect(res.body.data.results).toEqual([expect.objectContaining({ id: F1, ok: true, message: 'Ready for review.' })])
  })

  it('close needs a reason, closes on GitHub, takes it out of the queue and keeps the reason as a team note', async () => {
    const { app, db, calls } = setup()
    expect((await app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1] })).body.error?.code).toBe('REASON_REQUIRED')
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Fixed by hand in #44' })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r.ok).toBe(true)
    expect(calls).toContain('close:1')
    expect(state.finalized).toEqual([F1])
    expect(db.table('fix_merge_queue').find((q) => q.id === 'q1')?.state).toBe('removed')
    const note = db.table('report_comments')[0]
    expect(note).toMatchObject({ report_id: `r-${F1}`, visible_to_reporter: false, author_kind: 'admin' })
    expect(String(note.body)).toContain('Fixed by hand in #44')
  })

  it('close posts the reason on the pull request only when asked (opt-in), and audits that it did', async () => {
    const quiet = setup()
    await quiet.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Fixed by hand in #44' })
    expect(quiet.calls.some((c) => c.startsWith('comment:'))).toBe(false)

    const asked = setup()
    const res = await asked.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded into #1392', commentOnPr: true })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r).toMatchObject({ ok: true })
    expect(r.message).toContain('The reason is also on the pull request.')
    expect(asked.calls).toEqual(['close:1', 'comment:1:Closed from Mushi Mushi without merging. Reason: Folded into #1392'])
    const audit = asked.db.table('audit_logs').find((a) => (a.metadata as { action?: string } | null)?.action === 'close')
    expect(audit?.metadata).toMatchObject({ commentOnPr: true })

    // Only Close comments: another action ignores the flag.
    const other = setup()
    await other.app.call('POST', '/v1/admin/pipeline/actions', { action: 'update_branch', fixIds: [F1], commentOnPr: true })
    expect(other.calls.some((c) => c.startsWith('comment:'))).toBe(false)
  })

  // A fix PR closed because it was folded into a batch is not a rejected fix (ADR 0124): the close
  // records the fold, from the person's "Folded into" (checked on GitHub) or GitHub's own answer.
  it('close with "Folded into #1392" checks that PR on GitHub, then records the fold', async () => {
    const pulled: number[] = []
    const { app, calls } = setup({
      pullHead: async (_t: string, _r: unknown, n: number) => {
        pulled.push(n)
        return { headSha: 'live-head', draft: false, state: 'open', merged: false }
      },
    })
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded into the batch', foldedInto: '#1392' })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r).toMatchObject({ ok: true })
    expect(r.message).toContain('Folded into #1392')
    expect(pulled).toEqual([1, 1392])
    expect(calls).toEqual(['close:1'])
    expect(state.folds).toEqual([{ number: 1392, url: 'https://github.com/kensaurus/glot.it/pull/1392' }])
  })

  it('a link to the same repository works; another repository, the PR itself or a PR GitHub lacks closes nothing', async () => {
    const link = setup()
    await link.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded', foldedInto: 'https://github.com/kensaurus/glot.it/pull/77' })
    expect(state.folds).toEqual([{ number: 77, url: 'https://github.com/kensaurus/glot.it/pull/77' }])

    for (const [foldedInto, why] of [['https://github.com/acme/other/pull/77', 'is not in kensaurus/glot.it'], ['#1', 'cannot be folded into itself']] as const) {
      const s = setup()
      const res = await s.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded', foldedInto })
      const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
      expect(r.ok).toBe(false)
      expect(r.message).toContain(why)
      expect(s.calls).toEqual([])
    }

    const missing = setup({ pullHead: async (_t: string, _r: unknown, n: number) => (n === 1 ? { headSha: 'h', draft: false, state: 'open', merged: false } : null) })
    const res = await missing.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded', foldedInto: 999 })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r.message).toContain('GitHub did not find #999')
    expect(missing.calls).toEqual([])

    const bad = setup()
    const invalid = await bad.app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Folded', foldedInto: 'the big batch' })
    expect(invalid.status).toBe(400)
  })

  it('a close with no "Folded into" asks GitHub whether the PR was folded, as the webhook does', async () => {
    const asked: string[] = []
    const { app } = setup({
      findFold: async (_t: string, a: { id: string }) => {
        asked.push(a.id)
        return { number: 1400, url: 'https://github.com/kensaurus/glot.it/pull/1400' }
      },
    })
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Superseded' })
    expect(asked).toEqual([F1])
    expect(state.folds).toEqual([{ number: 1400, url: 'https://github.com/kensaurus/glot.it/pull/1400' }])
    expect((res.body.data as { results: Array<{ message: string }> }).results[0].message).toContain('Folded into #1400')
  })

  it('a viewer is refused per item and nothing changes', async () => {
    const { app, calls } = setup()
    state.roles = { [P1]: 'viewer' }
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'update_branch', fixIds: [F1] })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r).toMatchObject({ ok: false, message: 'Viewers cannot change fixes.' })
    expect(calls).toEqual([])
  })

  // ADR 0090: the audit row comes first for every pipeline action.
  it('no audit row, no change: the PR stays open and in the queue', async () => {
    const { app, db, calls } = setup()
    const from = db.from.bind(db)
    ;(db as unknown as { from: unknown }).from = (table: string) =>
      table === 'audit_logs' ? { insert: async () => ({ data: null, error: { code: '57P01', message: 'down' } }) } : from(table)
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'close', fixIds: [F1], reason: 'Fixed by hand in #44' })
    expect([res.status, res.body.error?.code]).toEqual([503, 'AUDIT_UNAVAILABLE'])
    expect(calls).toEqual([])
    expect(db.table('fix_merge_queue').find((q) => q.id === 'q1')?.state).toBe('queued')
  })

  it('the audit row names the app and the fixes, written once per app reached', async () => {
    const { app, db } = setup()
    await app.call('POST', '/v1/admin/pipeline/actions', { action: 'update_branch', fixIds: [F1, F3] })
    const rows = db.table('audit_logs').filter((a) => a.resource_type === 'pipeline_action')
    expect(rows.map((r) => [r.project_id, (r.metadata as { fixIds: string[] }).fixIds])).toEqual([[P1, [F1]], [P2, [F3]]])
  })

  it('update branch is pinned to the head GitHub reports', async () => {
    const { app, calls } = setup()
    await app.call('POST', '/v1/admin/pipeline/actions', { action: 'update_branch', fixIds: [F1] })
    expect(calls).toEqual(['update:1:live-head'])
  })

  it('a conflict agent is refused once the PR used both', async () => {
    const { app, db } = setup()
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'conflict_agent', fixIds: [F3] })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r.ok).toBe(false)
    expect(r.message).toContain('Both conflict agents')
    expect(db.table('fix_merge_queue').find((q) => q.id === 'q3')?.state).toBe('resolving')
  })

  it('no agent is sent to a conflict of upkeep (ADR 0161), and the page does not offer one', async () => {
    const upkeep = (db: FakeDb) => {
      db.table('byok_keys').find((k) => k.id === 'k1')!.status = 'active'
      db.table('fix_attempts').find((a) => a.id === F3)!.agent = 'upkeep'
      db.table('skill_runs').push({ id: F3, kind: 'upkeep' })
      Object.assign(db.table('fix_merge_queue').find((q) => q.id === 'q3')!, { state: 'blocked', conflict_agents: 0 })
    }
    state.followupsOn = true
    const { app, db, calls } = setup()
    upkeep(db)
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'conflict_agent', fixIds: [F3] })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^Merge conflict: no agent works on an upkeep pull request by itself/) })
    expect(calls).toEqual([])
    const asks = (await offered(P2, upkeep)).filter((o) => o.fixId === F3 && o.action === 'conflict_agent')
    expect(asks.every((o) => o.blocked === r.message)).toBe(true)
  })

  it('a conflict agent under the cap hands the row back to the worker when a cloud agent can run', async () => {
    const { app, db, calls } = setup()
    state.followupsOn = true
    db.table('byok_keys').find((k) => k.id === 'k1')!.status = 'active'
    db.table('fix_merge_queue').find((q) => q.id === 'q3')!.conflict_agents = 1
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'conflict_agent', fixIds: [F3] })
    expect((res.body.data as { results: Array<{ ok: boolean }> }).results[0].ok).toBe(true)
    expect(db.table('fix_merge_queue').find((q) => q.id === 'q3')).toMatchObject({ state: 'resolving', cursor_agent_id: null })
    expect(calls).toContain(`run:${P2}`)
  })

  it('with no cloud agent possible, a conflict needs a person on GitHub, with the PR link', async () => {
    const { app, db, calls } = setup()
    db.table('fix_merge_queue').find((q) => q.id === 'q3')!.conflict_agents = 1
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'conflict_agent', fixIds: [F3] })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r.ok).toBe(false)
    expect(r.message).toBe(
      'Needs a person: resolve the conflict on GitHub (https://github.com/kensaurus/glot.it/pull/12). Review changes are off for this team, so no conflict agent can run.',
    )
    expect(db.table('fix_merge_queue').find((q) => q.id === 'q3')).toMatchObject({ state: 'resolving', conflict_agents: 1 })
    expect(calls).toEqual([])
  })

  it('CI repair goes to the cloud agent when follow-ups can run there', async () => {
    const { app, db } = setup()
    state.followupsOn = true
    db.table('byok_keys').find((k) => k.id === 'k1')!.status = 'active'
    state.enqueue = { queued: true }
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({ ok: true, message: 'Queued a cloud CI-repair agent; it starts within 10 minutes.' })
    expect(db.table('fix_events').filter((e) => String(e.dedupe_key ?? '').startsWith('local-ci-repair-request:'))).toHaveLength(0)
  })

  it('CI repair with cloud follow-ups off is handed to the local mushi work lanes, which read the request', async () => {
    const { app, db } = setup()
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
    expect(r).toMatchObject({
      ok: true,
      message: 'Queued for the apps on your own computer (glot.it): mushi work --followups takes it on its next run. Review changes are off for this team.',
    })
    const req = db.table('fix_events').find((e) => e.dedupe_key === `local-ci-repair-request:${F1}:head-${F1}`)
    expect(req).toMatchObject({ fix_attempt_id: F1, kind: 'followup', status: 'pending', label: 'CI repair handed to the local lanes' })
    // Twice is one request (dedupe key), and still a success.
    const again = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    expect((again.body.data as { results: Array<{ ok: boolean }> }).results[0].ok).toBe(true)
  })

  it('CI repair with follow-ups on but no usable Cursor key also goes local', async () => {
    const { app } = setup()
    state.followupsOn = true
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    // With cloud follow-ups on, a cloud-agent PR is not the local lanes' either: it says why neither can.
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({
      ok: false,
      message: expect.stringContaining('No Cursor key can run cloud agents for this app, and the apps on your own computer cannot take it'),
    })
  })

  it('CI repair on a PR a local lane opened goes to the local lanes even when cloud follow-ups can run', async () => {
    // glot.it #1032 (2026-11-16): the console answered "Only pull requests a Mushi
    // cloud agent opened get follow-ups" and nothing could repair it.
    const { app, db } = setup()
    state.followupsOn = true
    db.table('byok_keys').find((k) => k.id === 'k1')!.status = 'active'
    state.enqueue = { queued: true }
    db.table('fix_attempts').find((a) => a.id === F1)!.agent = 'mcp'
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({
      ok: true,
      message: 'Queued for the apps on your own computer (glot.it): mushi work --followups takes it on its next run. A local mushi work lane opened this pull request.',
    })
    expect(db.table('fix_events').find((e) => e.dedupe_key === `local-ci-repair-request:${F1}:head-${F1}`)).toMatchObject({ label: 'CI repair handed to the local lanes' })
  })

  it('the pipeline offers CI repair on a local-lane PR while cloud follow-ups can run', async () => {
    const cases = await offered(P1, (db) => {
      state.followupsOn = true
      db.table('byok_keys').find((k) => k.id === 'k1')!.status = 'active'
      db.table('fix_attempts').find((a) => a.id === F1)!.agent = 'mcp'
    })
    expect(cases.find((c) => c.fixId === F1 && c.action === 'ci_repair')?.blocked).toBeUndefined()
  })

  it('a hand-off the local lanes cannot take says why: CI is green', async () => {
    const { app, db } = setup()
    db.table('ci_jobs').find((j) => j.head_sha === `head-${F1}`)!.conclusion = 'success'
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'ci_repair', fixIds: [F1] })
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({
      ok: false,
      message: expect.stringContaining('Review changes are off for this team, and the apps on your own computer cannot take it: CI on its commit is not failing'),
    })
  })

  it('a fix-first follow-up goes to the local lanes while cloud follow-ups are off', async () => {
    const { app, db } = setup()
    const rv = db.table('fix_reviews').find((r) => r.fix_attempt_id === F1)!
    rv.verdict = 'fix_first'
    rv.findings = [{ issue: 'Fixes one case of three.', severity: 'major' }]
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'followup', fixIds: [F1] })
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({ ok: true, message: expect.stringContaining('Queued for the apps on your own computer (glot.it)') })
    expect(db.table('fix_events').find((e) => e.dedupe_key === `local-followup-request:${F1}:head-${F1}`)).toBeTruthy()
  })

  it('train retry runs the queue and says when no train could leave yet', async () => {
    const { app, calls } = setup()
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'train_retry', projectId: P1 })
    expect(calls).toEqual([`run:${P1}`])
    const results = (res.body.data as { results: Array<{ id: string; ok: boolean; message: string }> }).results
    expect(results).toEqual([{ id: 'kensaurus/glot.it', ok: false, message: 'No train left: the next one may leave at 16:00 UTC (one train every 360 min).' }])
  })
})

// Report 69fcafcb: /pipeline offered Re-run CI that always 403'd and CI repair
// the server refused for reasons it already knew. Every item now carries the
// refusals the read can see, in the action routes' own words.
type Item = { id: string; blocked: Record<string, string> }
type Group = { id: string; actions: string[]; items: Item[] }

const ROUTE_ACTIONS = ['ci_repair', 'followup', 'conflict_agent', 'remove', 'update_branch', 'mark_ready', 'close']

async function offered(projectId: string | undefined, prepare: (db: FakeDb) => void) {
  const { app, db } = setup()
  prepare(db)
  state.query = projectId ? { projectId } : {}
  const res = await app.call('GET', '/v1/admin/pipeline')
  const stages = (res.body.data as { stages: Array<{ groups: Group[] }> }).stages
  const out: Array<{ fixId: string; action: string; blocked: string | undefined }> = []
  for (const s of stages)
    for (const g of s.groups)
      for (const i of g.items)
        for (const action of g.actions)
          if (ROUTE_ACTIONS.includes(action) && i.id.startsWith('3000000')) out.push({ fixId: i.id, action, blocked: i.blocked[action] })
  return out
}

const twoRounds = (db: FakeDb) => {
  db.table('fix_review_followups').push(
    { id: 'fu1', fix_attempt_id: F1, status: 'completed', kind: 'ci_repair', head_sha_before: 'old-1', cursor_agent_id: 'bc-1' },
    { id: 'fu2', fix_attempt_id: F1, status: 'completed', kind: 'ci_repair', head_sha_before: 'old-2', cursor_agent_id: 'bc-2' },
  )
}

describe('what /pipeline offers is what the action routes do', () => {
  const scenarios: Array<[string, (db: FakeDb) => void]> = [
    ['follow-ups off, no usable Cursor key', () => {}],
    ['CI green on the reviewed head', (db) => {
      db.table('ci_jobs').find((j) => j.head_sha === `head-${F1}`)!.conclusion = 'success'
    }],
    ['both follow-up rounds used', twoRounds],
    ['conflict row under the cap, no cloud agent', (db) => {
      db.table('fix_merge_queue').find((q) => q.id === 'q3')!.conflict_agents = 1
    }],
  ]
  for (const [name, prepare] of scenarios) {
    it(`an offered action is never refused for a reason the read had, and a blocked one is refused with that reason (${name})`, async () => {
      const cases = await offered(undefined, prepare)
      expect(cases.length).toBeGreaterThan(0)
      for (const c of cases) {
        const { app, db } = setup()
        prepare(db)
        const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: c.action, fixIds: [c.fixId], reason: 'Checked by the test' })
        const [r] = (res.body.data as { results: Array<{ ok: boolean; message: string }> }).results
        const seen = { ...c, ok: r.ok, message: r.message }
        if (c.blocked) expect(seen).toMatchObject({ ok: false, message: c.blocked })
        else expect(seen).toMatchObject({ ok: true })
      }
    })
  }

  it('says why CI repair cannot run when both rounds were used', async () => {
    const cases = await offered(P1, twoRounds)
    expect(cases.find((c) => c.fixId === F1 && c.action === 'ci_repair')?.blocked).toBe(
      'Review changes are off for this team, and the apps on your own computer cannot take it: Both rounds of review changes were used on this pull request; a person decides what happens next.',
    )
  })

  it('Re-run CI is blocked for an app whose token GitHub refused, until its settings change', async () => {
    const read = async (settingsAt: string) => {
      const { app, db } = setup()
      db.table('fix_events').push({ fix_attempt_id: F1, project_id: P1, kind: 'ci_started', status: 'fail', at: '2026-10-26T10:00:00Z', label: 'Re-run refused', dedupe_key: `ci_rerun_refused:${F1}:2026-10-26T10:00:00Z` })
      db.table('project_settings').find((r) => r.project_id === P1)!.updated_at = settingsAt
      state.query = { projectId: P1 }
      const res = await app.call('GET', '/v1/admin/pipeline')
      const ci = (res.body.data as { stages: Array<{ id: string; groups: Group[] }> }).stages.find((s) => s.id === 'ci')!
      return ci.groups.find((g) => g.id === 'ci_red_queued')!.items[0].blocked.rerun_ci
    }
    expect(await read('2026-10-01T00:00:00Z')).toMatch(/^The GitHub token cannot re-run workflows: give it Actions: Read and write/)
    // A settings save after the refusal (a new token) offers it again.
    expect(await read('2026-10-26T11:00:00Z')).toBeUndefined()
  })
})

describe('GET /v1/admin/pipeline/fix/:id', () => {
  it('names the live failing checks from GitHub, ahead of an older ci_jobs row', async () => {
    expect(routes.defaultPipelineDeps.failingCheckNames).toBe(fetchFailingCheckNames)
    const { app } = setup()
    state.failingNames = new Set(['zeta job', 'alpha job'])
    const res = await app.call('GET', '/v1/admin/pipeline/fix/:id', undefined, { id: F1 })
    expect(res.status).toBe(200)
    expect((res.body.data as { item: { failingChecks: string[] } }).item.failingChecks).toEqual(['alpha job', 'zeta job'])
  })

  it("returns one fix's group, actions, refusals and failing checks", async () => {
    const { app } = setup()
    const res = await app.call('GET', '/v1/admin/pipeline/fix/:id', undefined, { id: F1 })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      stage: 'ci',
      groupId: 'ci_red_queued',
      tone: 'stuck',
      actions: expect.arrayContaining(['ci_repair', 'rerun_ci']),
      item: { id: F1, failingChecks: ['Build & Test'], blocked: {} },
    })
  })

  it("a fix in no group answers with nulls; another team's fix is a 404", async () => {
    const { app, db } = setup()
    const F4 = '3000000d-0000-4000-8000-000000000000'
    db.table('fix_attempts').push(attempt(F4, { pr_state: 'closed' }))
    const none = await app.call('GET', '/v1/admin/pipeline/fix/:id', undefined, { id: F4 })
    expect(none.body.data).toMatchObject({ stage: null, groupId: null, item: null, actions: [] })
    state.accessible = [P2]
    expect((await app.call('GET', '/v1/admin/pipeline/fix/:id', undefined, { id: F1 })).status).toBe(404)
    expect((await app.call('GET', '/v1/admin/pipeline/fix/:id', undefined, { id: 'nope' })).status).toBe(400)
  })
})

describe('local workers on /pipeline (ADR 0048)', () => {
  const C1 = '5000000a-0000-4000-8000-000000000000'
  const seedInfra = (db: FakeDb, over: Record<string, unknown> = {}) => {
    db.table('work_lanes').push({ id: 'lane-1', host_id: 'host-1', project_id: P1, name: 'glot', paused: false, drain: false, stop_at: null, mode: 'fix', model: 'grok-4.7-xhigh-fast' })
    db.table('work_hosts').push({ id: 'host-1', last_heartbeat_at: '2026-10-26T11:59:00Z', revoked_at: null })
    db.table('work_claims').push({
      id: C1, project_id: P1, report_id: 'r-new', lane_id: 'lane-1', host_id: 'host-1', status: 'done', outcome: 'failed', failure_kind: 'infra',
      detail: 'git fetch: Permission denied', auto_requeued: false, claimed_at: '2026-10-26T10:00:00Z', finished_at: '2026-10-26T10:05:00Z', ...over,
    })
  }

  it('lists runs the machine stopped, with Requeue, and counts the registered lane as an opener', async () => {
    const { app, db } = setup()
    seedInfra(db)
    const res = await app.call('GET', '/v1/admin/pipeline')
    const stages = (res.body.data as { stages: Array<{ groups: Array<{ id: string; actions: string[]; items: Array<{ id: string; reportId: string | null }> }> }> }).stages
    const group = stages.flatMap((s) => s.groups).find((g) => g.id === 'local_infra')
    expect(group?.actions).toEqual(['requeue'])
    expect(group?.items.map((i) => [i.id, i.reportId])).toEqual([[C1, 'r-new']])
    const openers = (res.body.data as { dispatchers: Array<{ projectId: string; opener: string; problem: string | null; local: { lanes: number; lanesActive: number; models: string[] } }> }).dispatchers
    const p1 = openers.find((d) => d.projectId === P1)!
    expect(p1.local).toMatchObject({ lanes: 1, lanesActive: 1, models: ['grok-4.7-xhigh-fast'] })
    // Auto-fix is on with no agent key, but a lane takes the app's reports: nothing is left unopened.
    expect(p1.problem).toBeNull()
  })

  it('a run already put back once on its own is not listed', async () => {
    const { app, db } = setup()
    seedInfra(db, { auto_requeued: true })
    const res = await app.call('GET', '/v1/admin/pipeline')
    const stages = (res.body.data as { stages: Array<{ groups: Array<{ id: string }> }> }).stages
    expect(stages.flatMap((s) => s.groups).some((g) => g.id === 'local_infra')).toBe(false)
  })

  it('requeue puts the report at the front of its lane; a viewer is refused', async () => {
    const { app, db } = setup()
    seedInfra(db)
    db.table('work_queue').push({ id: 'q-old', lane_id: 'lane-1', project_id: P1, report_id: 'r-other', position: 1_800_000_000, source: 'console' })
    state.roles = { [P1]: 'viewer' }
    const refused = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'requeue', claimIds: [C1] })
    expect((refused.body.data as { results: Array<{ ok: boolean }> }).results[0]!.ok).toBe(false)
    state.roles = {}
    const res = await app.call('POST', '/v1/admin/pipeline/actions', { action: 'requeue', claimIds: [C1] })
    expect((res.body.data as { results: Array<{ ok: boolean; message: string }> }).results[0]).toMatchObject({ ok: true })
    const queue = [...db.table('work_queue')].sort((a, b) => Number(a.position) - Number(b.position))
    expect(queue.map((q) => q.report_id)).toEqual(['r-new', 'r-other'])
    expect(queue[0]).toMatchObject({ source: 'requeue', lane_id: 'lane-1' })
  })
})

describe('readPipeline: independent reads run side by side', () => {
  // Every table read waits READ ms. 120 open PRs make the per-PR reads span
  // several chunks (fix_events reads 20 PRs at a time). Read one after
  // another, the pipeline took many rounds of reads; side by side, a few.
  const READ = 25
  const seedMany = (db: FakeDb) => {
    for (let i = 0; i < 120; i++) {
      const id = `3100${String(i).padStart(4, '0')}-0000-4000-8000-000000000000`
      db.table('fix_attempts').push(attempt(id, { pr_number: 100 + i, pr_url: `https://github.com/kensaurus/glot.it/pull/${100 + i}`, commit_sha: `h-${i}`, check_run_conclusion: i % 3 ? 'success' : 'failure' }))
      db.table('fix_events').push({ fix_attempt_id: id, at: '2026-10-26T08:00:00Z', label: `CI finished: ${i % 3 ? 'passed' : 'failed'}` })
      db.table('fix_reviews').push({ fix_attempt_id: id, status: 'completed', verdict: i % 2 ? 'merge' : 'fix_first', summary: 'ok', findings: [], error: null, head_sha: `h-${i}`, completed_at: '2026-10-23T01:00:00Z', created_at: '2026-10-23T00:20:00Z', id: `rv-${i}`, project_id: P1, report_id: `r-${id}` })
    }
  }

  it('returns the same picture with read latency, in a few rounds of reads', async () => {
    const { db } = setup()
    seedMany(db)
    const fast = await routes.readPipeline(db as never, [P1, P2], NOW)
    const slowDb = makeFakeDb(db.tables, { readDelayMs: () => READ })
    // On a fake clock: each READ ms step is one round of reads, whatever the machine's load.
    const { value: slow, ms: took } = await fakeElapsed(() => routes.readPipeline(slowDb as never, [P1, P2], NOW), READ)
    expect(slow).toEqual(fast)
    expect(took).toBeGreaterThan(0)
    expect(took).toBeLessThan(7 * READ)
  })
})
