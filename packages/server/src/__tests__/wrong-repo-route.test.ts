/**
 * A fix goes to the repository its report points to, and "the code is in another repository" never
 * closes a report (2026-12-17; repo-target.ts, repo-target-db.ts, agent-verdict.ts). On 2026-12-16 five
 * verified backend bugs were sent to the app's frontend repository and closed on that answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }

const { afterWrongRepo, dispatchRepoId, namesRepo, pickRepo } = await import('../../supabase/functions/_shared/repo-target.ts')
const { routeDispatchToRepo } = await import('../../supabase/functions/_shared/repo-target-db.ts')
const { isSiblingDispatch } = await import('../../supabase/functions/_shared/autofix-budget.ts')
const { applyNoPrVerdict } = await import('../../supabase/functions/_shared/no-pr-verdict.ts')
const { resetRolloutCache } = await import('../../supabase/functions/_shared/rollout.ts')

const P = 'p-1'
const R = 'r-1'
const FRONT = { id: 'front', project_id: P, repo_url: 'https://github.com/acme/shop-web', is_primary: true, path_globs: ['apps/**', 'src/**', 'public/**'] }
const BACK = { id: 'back', project_id: P, repo_url: 'https://github.com/acme/shop_backend.git', is_primary: false, path_globs: ['src/**', 'prisma/**'] }
const THIRD = { id: 'third', project_id: P, repo_url: 'https://github.com/acme/shop', is_primary: false, path_globs: ['terraform/**'] }

describe('pickRepo', () => {
  const repos = [FRONT, BACK]
  it('the component names the repository', () => {
    expect(pickRepo({ component: 'shop_backend/src/controllers/queue.controller.ts', description: 'Seen from shop-web.' }, repos)?.repo.id).toBe('back')
    expect(pickRepo({ component: 'shop-web/src/Card.tsx' }, repos)?.repo.id).toBe('front')
  })
  it('the report names exactly one', () => {
    expect(pickRepo({ component: 'Queue API', description: '**Evidence** at b573e4e (shop_backend)' }, repos)?.repo.id).toBe('back')
    expect(pickRepo({ description: 'shop-web calls shop_backend' }, repos)).toBeNull()
  })
  it('files that sit in only one repository\'s folders; a shared folder says nothing', () => {
    expect(pickRepo({ description: 'In prisma/schema.prisma the column is nullable.' }, repos)?.repo.id).toBe('back')
    expect(pickRepo({ description: 'In src/lib/date.ts the zone is wrong.' }, repos)).toBeNull()
    expect(pickRepo({ description: 'prisma/schema.prisma and public/app.css' }, repos)).toBeNull()
  })
  it('a repository whose name starts another one\'s is not named by it', () => {
    expect(namesRepo('shop_backend/src/a.ts', THIRD.repo_url)).toBe(false)
    expect(pickRepo({ component: 'shop_backend/src/a.ts' }, [FRONT, THIRD, BACK])?.repo.id).toBe('back')
  })
  it('one linked repository: nothing to pick', () => expect(pickRepo({ component: 'shop_backend/a.ts' }, [FRONT])).toBeNull())
})

describe('routeDispatchToRepo', () => {
  const world = (report: Record<string, unknown>, meta: Record<string, unknown> = { trigger: 'automatic' }, repos: Array<Record<string, unknown>> = [FRONT, BACK]) => {
    const db = makeFakeDb({ project_repos: repos, reports: [{ id: R, project_id: P, ...report }], fix_dispatch_jobs: [{ id: 'j', project_id: P, report_id: R, dispatch_metadata: meta }] }, { autoId: true })
    return { db, dispatch: { id: 'j', project_id: P, report_id: R, dispatch_metadata: meta as unknown } }
  }
  it('keeps the chosen repository on the job, and the job still meets every automatic gate', async () => {
    const { db, dispatch } = world({ component: 'shop_backend/src/a.ts' })
    await routeDispatchToRepo(db as never, dispatch)
    expect(dispatchRepoId(dispatch.dispatch_metadata)).toBe('back')
    expect(db.table('fix_dispatch_jobs')[0]!.dispatch_metadata).toMatchObject({ trigger: 'automatic', routed_repo_id: 'back' })
    expect(isSiblingDispatch(dispatch)).toBe(false)
  })
  it('a repository a person chose wins; unclear evidence keeps the primary one', async () => {
    const chosen = world({ component: 'shop_backend/src/a.ts' }, { trigger: 'manual', target_repo_id: 'front' })
    await routeDispatchToRepo(chosen.db as never, chosen.dispatch)
    expect(dispatchRepoId(chosen.dispatch.dispatch_metadata)).toBe('front')
    const unclear = world({ description: 'It looks odd.' })
    await routeDispatchToRepo(unclear.db as never, unclear.dispatch)
    expect(dispatchRepoId(unclear.dispatch.dispatch_metadata)).toBeNull()
  })
})

describe('the agent answers: the code is in another repository', () => {
  beforeEach(() => resetRolloutCache())
  const NOW = new Date('2026-12-17T03:00:00Z')
  const at = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()
  interface Job { attempt: string; meta?: Record<string, unknown>; hoursAgo?: number }
  function world(jobs: Job[], opts: { repos?: Array<Record<string, unknown>>; reopenedAt?: string | null; open?: boolean; report?: Record<string, unknown> } = {}): FakeDb {
    return makeFakeDb(
      {
        project_settings: [{ project_id: P, release_ring: 0, sentry_project_slug: null, sentry_extra_project_slugs: [] }],
        release_flags: [{ name: 'verdict_auto_close', stage: 'ring0' }],
        project_repos: opts.repos ?? [FRONT, BACK],
        reports: [{ id: R, project_id: P, status: 'fixing', reopened_at: opts.reopenedAt ?? null, component: 'Queue', description: 'The list shows every job.', custom_metadata: {}, ...(opts.report ?? {}) }],
        fix_attempts: [
          ...jobs.map((j) => ({ id: j.attempt, project_id: P, report_id: R, status: 'failed', failure_category: 'wrong_repo', pr_url: null, pr_state: null, merged_at: null, created_at: at(j.hoursAgo ?? 1) })),
          ...(opts.open ? [{ id: 'other', project_id: P, report_id: R, status: 'running', failure_category: null, pr_url: null, pr_state: null, merged_at: null, created_at: at(0) }] : []),
        ],
        fix_dispatch_jobs: jobs.map((j, i) => ({ id: `j${i}`, project_id: P, report_id: R, fix_attempt_id: j.attempt, requested_by: 'u-1', inventory_action_node_id: null, status: 'skipped', dispatch_metadata: j.meta ?? { trigger: 'manual' }, created_at: at(j.hoursAgo ?? 1) })),
        fix_events: [],
        report_external_issues: [],
      },
      { autoId: true },
    )
  }
  const answer = (db: FakeDb, attemptId: string, reason: string | null = 'The code is in the backend.') =>
    applyNoPrVerdict(db as never, { attemptId, reportId: R, projectId: P, agent: 'cursor_cloud' }, { category: 'wrong_repo', reason }, { credentials: async () => null, now: () => NOW })
  const queued = (db: FakeDb) => db.table('fix_dispatch_jobs').filter((j) => j.status === 'queued')

  it('goes once to the other linked repository: same instructions, same payer, same trigger, report open', async () => {
    const meta = { trigger: 'manual', cursor_key_id: 'key-1', person_answer: { text: 'Check the owner.' }, target_repo_id: 'front', target_repo_url: FRONT.repo_url }
    const db = world([{ attempt: 'a1', meta }])
    await answer(db, 'a1')
    expect(queued(db)).toHaveLength(1)
    expect(queued(db)[0]).toMatchObject({ report_id: R, requested_by: 'u-1', skill: 'dispatch_fix' })
    expect(queued(db)[0]!.dispatch_metadata).toEqual({ trigger: 'manual', cursor_key_id: 'key-1', person_answer: { text: 'Check the owner.' }, routed_repo_id: 'back', rerouted_from: 'a1' })
    expect(db.table('reports')[0]!.status).toBe('fixing')
    expect(db.table('fix_events')[0]).toMatchObject({ label: "Sent to the app's other repository" })
  })

  it('the second repository says the same: back in line with the reason, never dismissed, no third run', async () => {
    const db = world([{ attempt: 'a1', hoursAgo: 2 }, { attempt: 'a2', meta: { trigger: 'manual', routed_repo_id: 'back', rerouted_from: 'a1' } }])
    await answer(db, 'a2')
    expect(queued(db)).toEqual([])
    expect(db.table('reports')[0]).toMatchObject({ status: 'classified' })
    expect(db.table('reports')[0]!.processing_error).toMatch(/not in any of the repositories linked to this app/)
  })

  it('three linked repositories: one re-route only, then it stays open and names the one left', async () => {
    const repos = [FRONT, BACK, THIRD]
    const first = world([{ attempt: 'a1' }], { repos })
    // The answer names the repository: that one, not the first in the list.
    await answer(first, 'a1', 'This lives in acme/shop, under terraform.')
    expect(queued(first)[0]!.dispatch_metadata).toMatchObject({ routed_repo_id: 'third' })
    const second = world([{ attempt: 'a1', hoursAgo: 2 }, { attempt: 'a2', meta: { routed_repo_id: 'third', rerouted_from: 'a1' } }], { repos })
    await answer(second, 'a2')
    expect(queued(second)).toEqual([])
    expect(second.table('reports')[0]).toMatchObject({ status: 'classified' })
    expect(second.table('reports')[0]!.processing_error).toMatch(/acme\/shop_backend has not been tried/)
  })

  it('one linked repository, or none: back in line with what to do', async () => {
    const one = world([{ attempt: 'a1' }], { repos: [FRONT] })
    await answer(one, 'a1')
    expect(one.table('reports')[0]).toMatchObject({ status: 'classified' })
    expect(one.table('reports')[0]!.processing_error).toMatch(/not in acme\/shop-web\. Link the right repository/)
    const none = world([{ attempt: 'a1' }], { repos: [] })
    await answer(none, 'a1')
    expect(none.table('reports')[0]!.processing_error).toMatch(/has none linked/)
  })

  it('an answer from before the report was reopened rules nothing out', async () => {
    const db = world([{ attempt: 'old', meta: { routed_repo_id: 'back' }, hoursAgo: 30 }, { attempt: 'a1' }], { reopenedAt: at(5) })
    await answer(db, 'a1')
    expect(queued(db)[0]!.dispatch_metadata).toMatchObject({ routed_repo_id: 'back' })
  })

  it("another attempt still open leaves it alone; a local worker's answer starts no cloud agent", async () => {
    const open = world([{ attempt: 'a1' }], { open: true })
    await answer(open, 'a1')
    expect(queued(open)).toEqual([])
    expect(open.table('reports')[0]!.status).toBe('fixing')
    const local = world([])
    await answer(local, 'a-local')
    expect(queued(local)).toEqual([])
    expect(local.table('reports')[0]).toMatchObject({ status: 'classified' })
    expect(local.table('reports')[0]!.processing_error).toMatch(/acme\/shop_backend has not been tried/)
  })
})

it('afterWrongRepo never says close', () => {
  for (const canReroute of [true, false]) for (const repos of [[], [FRONT], [FRONT, BACK]]) for (const tried of [[], ['front'], ['front', 'back']]) {
    expect(['reroute', 'back_in_line']).toContain(afterWrongRepo({ repos, tried: new Set(tried), canReroute, reason: null, report: {} }).do)
  }
})
