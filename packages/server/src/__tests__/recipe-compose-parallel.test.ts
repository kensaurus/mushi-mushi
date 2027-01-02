/**
 * The recipe's live GitHub reads run side by side (2026-12-03). One after
 * another (stack, then the default head, then its CI run, then the Actions
 * env names, after every database read) they were about 3 s of a
 * repo-connected app's 4 s compose, and the Apps page waits for its slowest
 * app. Proven by start order, not by a clock: the env names and the stack are
 * read while the default head has not answered yet, and GitHub is asked
 * before the database reads that follow the first round.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let compose: typeof import('../../supabase/functions/api/routes/recipe-compose.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  compose = await import('../../supabase/functions/api/routes/recipe-compose.ts')
})

const NOW = new Date('2026-12-03T04:00:00Z')
const repo = { ref: { owner: 'acme', repo: 'app' }, token: 't', repoUrl: 'https://github.com/acme/app', defaultBranchHint: 'main' }
const RUN = { status: 'completed', conclusion: 'success', updatedAt: '2026-12-03T03:00:00Z', name: 'ci', htmlUrl: 'https://github.com/acme/app/actions/runs/1' }

function setup(pid: string, gh: { head?: () => Promise<{ branch: string; sha: string }>; names?: () => Promise<string[]> } = {}) {
  const log: string[] = []
  const db = makeFakeDb(
    {
      projects: [{ id: pid, slug: 'app', organization_id: null }],
      project_settings: [{ project_id: pid, sentry_dsn: 'https://x@sentry.io/1' }],
    },
    { readDelayMs: (table) => (log.push(`db:${table}`), 0) },
  )
  const deps = {
    resolveRepo: vi.fn(async () => ({ ok: true as const, repo })),
    detectStack: vi.fn(async () => (log.push('gh:stack'), null)),
    getDefaultHead: vi.fn(() => (log.push('gh:head'), gh.head ? gh.head() : Promise.resolve({ branch: 'main', sha: 'h1' }))),
    fetchWorkflowRun: vi.fn(async () => (log.push('gh:run'), RUN)),
    listActionsNames: vi.fn(() => (log.push('gh:names'), gh.names ? gh.names() : Promise.resolve(['NEXT_PUBLIC_MUSHI_PROJECT_ID']))),
    requiredEnvNames: () => ['NEXT_PUBLIC_MUSHI_PROJECT_ID'],
    now: () => NOW,
  }
  return { db, deps, log }
}

describe('composeRecipe: the GitHub reads run side by side', () => {
  it('reads the env names and the stack while the default head has not answered', async () => {
    const pid = '30000001-0000-4000-8000-000000000001'
    let answerHead!: (h: { branch: string; sha: string }) => void
    const { db, deps } = setup(pid, { head: () => new Promise((r) => (answerHead = r)) })
    const composed = compose.composeRecipe(db as never, deps as never, pid)
    await vi.waitFor(() => expect(deps.getDefaultHead).toHaveBeenCalledTimes(1))
    // Serial, these waited for the head and its CI run.
    expect(deps.listActionsNames).toHaveBeenCalledTimes(1)
    expect(deps.detectStack).toHaveBeenCalledTimes(1)
    expect(deps.fetchWorkflowRun).not.toHaveBeenCalled()
    answerHead({ branch: 'main', sha: 'h1' })
    const { response } = await composed
    // Same answer as before: the CI run of that head, the env names checked when they were read.
    expect(deps.fetchWorkflowRun).toHaveBeenCalledWith(repo, 'main', 'h1')
    expect(response.elements.ci.facts).toMatchObject({ branch: 'main', conclusion: 'success' })
    expect(response.elements.env.state).toBe('ok')
    expect(response.elements.env.lastCheckedAt).toBe(NOW.toISOString())
  })

  it("asks for the env names the repo's recipe lists; an empty list is not an answer", async () => {
    const withRecipe = async (pid: string, required: unknown[]) => {
      const { deps } = setup(pid, { names: () => Promise.resolve(['OWN_KEY']) })
      const db = makeFakeDb({
        projects: [{ id: pid, slug: 'app', organization_id: null }],
        project_settings: [{ project_id: pid }],
        app_recipe_snapshots: [{ id: `s-${pid}`, project_id: pid, is_current: true, captured_at: NOW.toISOString(), manifest: { version: 1, env: { required } }, validation_errors: [] }],
      })
      return (await compose.composeRecipe(db as never, deps as never, pid)).response.elements.env
    }
    const listed = await withRecipe('30000001-0000-4000-8000-0000000000a1', [{ name: 'OWN_KEY', in: ['github-actions'] }, { name: 'ONLY_AT_RUNTIME', in: ['runtime'] }])
    expect(listed).toMatchObject({ state: 'ok', facts: { required: 1, missing: 0 } })
    const missing = await withRecipe('30000001-0000-4000-8000-0000000000a2', [{ name: 'OTHER_KEY', in: ['github-actions'] }])
    expect(missing.reason).toContain('Missing from GitHub: OTHER_KEY')
    const empty = await withRecipe('30000001-0000-4000-8000-0000000000a3', [])
    expect(empty.reason).toContain('Missing from GitHub: NEXT_PUBLIC_MUSHI_PROJECT_ID')
  })

  it('asks GitHub before the database reads that follow the first round', async () => {
    const pid = '30000001-0000-4000-8000-000000000002'
    const { db, deps, log } = setup(pid)
    await compose.composeRecipe(db as never, deps as never, pid)
    for (const later of ['db:metric_series', 'db:integration_health_history', 'db:releases']) {
      expect(log, later).toContain(later)
      for (const gh of ['gh:head', 'gh:names', 'gh:stack']) expect(log.indexOf(gh), `${gh} before ${later}`).toBeLessThan(log.indexOf(later))
    }
  })

  it('the CI card names a check of another workflow that fails now, though the run GitHub answers with passed', async () => {
    const pid = '30000001-0000-4000-8000-0000000000c1'
    const { deps } = setup(pid)
    const job = (run_id: number, workflow_name: string, job_name: string, conclusion: string) => ({ project_id: pid, repo: 'acme/app', head_branch: 'main', run_id, run_attempt: 1, workflow_name, event: 'push', job_name, status: 'completed', conclusion, infra: false, gh_created_at: '2026-12-03T02:00:00Z', completed_at: '2026-12-03T02:10:00Z' })
    const db = makeFakeDb({
      projects: [{ id: pid, slug: 'app', organization_id: null }],
      project_settings: [{ project_id: pid }],
      ci_jobs: [job(2, 'ci', 'build', 'success'), job(1, 'nightly', 'scan', 'failure')],
    })
    const { ci } = (await compose.composeRecipe(db as never, deps as never, pid)).response.elements
    expect(ci.reason).toBe('1 code check fails on your main branch: scan.')
    expect(ci.links).toEqual([{ label: 'See what failed', to: '/ci' }])
  })

  it('reads the deploy checks while GitHub has not answered', async () => {
    const pid = '30000001-0000-4000-8000-000000000005'
    let answerHead!: (h: { branch: string; sha: string }) => void
    const { deps } = setup(pid, { head: () => new Promise((r) => (answerHead = r)) })
    const log: string[] = []
    const db = makeFakeDb(
      {
        projects: [{ id: pid, slug: 'app', organization_id: null }],
        project_settings: [{ project_id: pid }],
        app_recipe_snapshots: [{ id: `s-${pid}`, project_id: pid, is_current: true, captured_at: NOW.toISOString(), manifest: { version: 1, deploy: { targets: [{ id: 'web' }] } }, validation_errors: [] }],
        deploy_observations: [{ project_id: pid, target_id: 'web', ok: true, error: null, observed_at: '2026-12-03T03:30:00Z', observed_version: '1.0.0', observed_commit: 'h1', source: 'probe' }],
      },
      { readDelayMs: (table) => (log.push(table), 0) },
    )
    const composed = compose.composeRecipe(db as never, deps as never, pid)
    await vi.waitFor(() => expect(log).toContain('deploy_observations'))
    answerHead({ branch: 'main', sha: 'h1' })
    const { response, details } = await composed
    expect(response.elements.deploy.lastCheckedAt).toBe('2026-12-03T03:30:00Z')
    expect(details.deploy.targets).toEqual([expect.objectContaining({ targetId: 'web', ok: true, version: '1.0.0' })])
  })

  it('counts the open findings of a busy app after one page, the runs side by side, and exactly', async () => {
    const runIds = Array.from({ length: 12 }, (_, i) => `run-${i}`)
    const findings = Array.from({ length: 5_400 }, (_, i) => ({ id: `f${String(i).padStart(5, '0')}`, gate_run_id: runIds[i % 9], severity: i % 2 ? 'warn' : 'error', allowlisted: false }))
    let reads = 0
    const db = makeFakeDb({ gate_findings: findings }, { maxRows: 1000, readDelayMs: () => (reads++, 0) })
    const from = db.from.bind(db)
    let open = 0
    let most = 0
    ;(db as unknown as { from: unknown }).from = (table: string) => {
      most = Math.max(most, ++open)
      setTimeout(() => open--, 0)
      return from(table)
    }
    const counts = await compose.openFindingCounts(db as never, runIds)
    expect(Object.fromEntries(counts)).toEqual(Object.fromEntries(runIds.slice(0, 9).map((id) => [id, 600])))
    // One page, then one count per run: five pages came first before 2026-12-30.
    expect(reads).toBe(1 + runIds.length)
    expect(most).toBeGreaterThan(1)
  })

  it('a failed CI read does not stop the env names, and each card names its own failure', async () => {
    const pid = '30000001-0000-4000-8000-000000000003'
    const { db, deps } = setup(pid, { head: () => Promise.reject(new Error('GitHub 502')) })
    const { response } = await compose.composeRecipe(db as never, deps as never, pid)
    expect(response.elements.ci.state).not.toBe('ok')
    expect(response.elements.ci.lastCheckedAt).toBeNull()
    expect(response.elements.env.state).toBe('ok')
    expect(deps.listActionsNames).toHaveBeenCalledTimes(1)
  })

  it('a failed env-name read does not stop the CI read', async () => {
    const pid = '30000001-0000-4000-8000-000000000004'
    const { db, deps } = setup(pid, { names: () => Promise.reject(new Error('GitHub 403')) })
    const { response } = await compose.composeRecipe(db as never, deps as never, pid)
    expect(response.elements.env.state).not.toBe('ok')
    expect(response.elements.env.lastCheckedAt).toBeNull()
    expect(response.elements.ci.facts).toMatchObject({ branch: 'main', conclusion: 'success' })
  })

  // The Apps page composes a page of apps at once: a cold 12-app page opened 36 GitHub requests
  // together. Requests are capped, not apps, so the database reads stay parallel.
  it('keeps at most GITHUB_IN_FLIGHT GitHub requests open across apps, and every card still answers', async () => {
    let open = 0
    let most = 0
    const answers: Array<() => void> = []
    const held = <T,>(value: T) => () => {
      open++
      most = Math.max(most, open)
      return new Promise<T>((resolve) => answers.push(() => (open--, resolve(value))))
    }
    const runs = Array.from({ length: 12 }, (_, i) => {
      const pid = `30000002-0000-4000-8000-${String(i).padStart(12, '0')}`
      const { db, deps } = setup(pid, { head: held({ branch: 'main', sha: 'h1' }), names: held(['NEXT_PUBLIC_MUSHI_PROJECT_ID']) })
      Object.assign(deps, { detectStack: vi.fn(held(null)), fetchWorkflowRun: vi.fn(held(RUN)) })
      return compose.composeRecipe(db as never, deps as never, pid)
    })
    let done = false
    const all = Promise.all(runs).finally(() => (done = true))
    // Answer one request at a time, so the next ones queue behind the cap.
    while (!done) {
      await vi.waitFor(() => expect(answers.length > 0 || done).toBe(true))
      answers.shift()?.()
      await new Promise((r) => setTimeout(r, 0))
    }
    const results = await all
    expect(most).toBe(compose.GITHUB_IN_FLIGHT)
    for (const { response } of results) {
      expect(response.elements.ci.facts).toMatchObject({ branch: 'main', conclusion: 'success' })
      expect(response.elements.env.state).toBe('ok')
    }
  })
})
