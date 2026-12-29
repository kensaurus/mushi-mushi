/**
 * FILE: packages/server/src/__tests__/fix-live.test.ts
 * PURPOSE: A merged fix becomes Live when a production deploy containing it is
 *          seen (_shared/fix-live.ts; owner's re-check, night of 1 Dec 2026,
 *          R10). Built from the live rows of bug 5b386672 (mushi-mushi): PR
 *          #1214 merged through release batch #1217 at 21 Nov 15:35:20 UTC,
 *          and the GitHub deployment of #1217's merge commit 0e9fb5d was
 *          recorded at 15:37:00. It read "Mushi Mushi has not seen it in
 *          production yet" on 1 Dec.
 */
import { describe, expect, it } from 'vitest'
import {
  deployRunsFromJobs,
  firstLiveDeploy,
  functionDeploysFromJobs,
  isAppDeployWorkflow,
  liveEvidence,
  newDeployObservations,
  sweepFixLive,
  type CiJobRow,
  type DeployEvidence,
  type FixLiveDeps,
  type MergedAttemptRow,
} from '../../supabase/functions/_shared/fix-live.ts'
import { fixParts, serverPartsNote } from '../../supabase/functions/_shared/fix-parts.ts'
import { deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'

const MERGE_1217 = '0e9fb5d6e99a619cc32ad1712c3f2c2e048f9f8a'
const PR_HEAD = 'c26fa330264e90e7261956e64be4d45004e96be2'

/** mushi-mushi's production GitHub deployments around the merge (deploy_observations, read-only 2026-12-02). */
const MUSHI_DEPLOYS = [
  { observed_at: '2026-11-21T12:52:21Z', observed_commit: '1e4f02253061dc98445c18387a71667b984b233f', source: 'github_deployment', environment: 'production', ok: true },
  { observed_at: '2026-11-21T15:37:00Z', observed_commit: MERGE_1217, source: 'github_deployment', environment: 'production', ok: true },
  { observed_at: '2026-11-21T15:40:12Z', observed_commit: MERGE_1217, source: 'github_deployment', environment: 'production', ok: true },
  { observed_at: '2026-11-22T01:56:13Z', observed_commit: 'bdaa2dddebd9b6622b241a1b41d3632dedc97ecb', source: 'github_deployment', environment: 'production', ok: true },
]

const attempt5b386672: MergedAttemptRow = {
  id: 'b48d9a24-75b0-451a-8b12-0eef23587965',
  project_id: '67a6453c-375d-41d7-833a-b33471159442',
  pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/1214',
  merged_at: '2026-11-21T15:35:20Z',
  merged_via_pr_number: 1217,
  merge_commit_sha: null,
}

function fakeDeps(over: Partial<FixLiveDeps> = {}) {
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = []
  const inserted: Array<Record<string, unknown>> = []
  const deps: FixLiveDeps = {
    now: new Date('2026-12-02T03:00:00Z'),
    readDeployJobs: async () => [],
    readMirroredCommits: async () => [],
    insertObservations: async (rows) => {
      inserted.push(...rows)
    },
    readMergedAttempts: async () => [attempt5b386672],
    readDeploys: async () => MUSHI_DEPLOYS,
    storedMergeSha: async () => null,
    githubMergeSha: async () => MERGE_1217,
    githubContains: async () => null,
    fixFiles: async () => ['apps/admin/src/App.tsx'],
    readFunctionDeploys: async () => [],
    migrationsAppliedAt: async () => null,
    updateAttempt: async (id, patch) => {
      updates.push({ id, patch })
    },
    ...over,
  }
  return { deps, updates, inserted }
}

describe('sweepFixLive: bug 5b386672', () => {
  it('reads Live from the deploy of the release batch merge commit, two minutes after the merge, with no compare call', async () => {
    let compares = 0
    const { deps, updates } = fakeDeps({ githubContains: async () => (compares++, true) })
    const summary = await sweepFixLive(deps)
    expect(summary).toMatchObject({ checked: 1, live: 1, waiting: 0 })
    expect(compares).toBe(0)
    expect(updates[0].patch).toMatchObject({
      merge_commit_sha: MERGE_1217,
      live_at: '2026-11-21T15:37:00Z',
      live_commit: MERGE_1217,
      live_source: 'github_deployment',
    })
  })

  it('never tests the PR head: a batch merge leaves it off the default branch', async () => {
    const seen: string[] = []
    const { deps } = fakeDeps({
      githubMergeSha: async () => MERGE_1217,
      githubContains: async (_a, base) => (seen.push(base), null),
    })
    await sweepFixLive(deps)
    expect(seen).not.toContain(PR_HEAD)
  })

  it('takes the stored batch merge commit before asking GitHub', async () => {
    let asked = false
    const { deps, updates } = fakeDeps({ storedMergeSha: async () => MERGE_1217, githubMergeSha: async () => ((asked = true), null) })
    await sweepFixLive(deps)
    expect(asked).toBe(false)
    expect(updates[0].patch.live_at).toBe('2026-11-21T15:37:00Z')
  })

  it('tells onLive once, after live_at is stored, and never for a fix still waiting; its failure stops nothing', async () => {
    const order: string[] = []
    const live = fakeDeps({ onLive: async (a) => void order.push(`live:${a.id}`), updateAttempt: async (id) => void order.push(`update:${id}`) })
    await sweepFixLive(live.deps)
    expect(order).toEqual([`update:${attempt5b386672.id}`, `live:${attempt5b386672.id}`])
    let told = 0
    const waiting = fakeDeps({ readDeploys: async () => MUSHI_DEPLOYS.slice(0, 1), githubContains: async () => false, onLive: async () => void told++ })
    expect((await sweepFixLive(waiting.deps)).waiting).toBe(1)
    expect(told).toBe(0)
    const failing = fakeDeps({ onLive: async () => { throw new Error('security-check down') } })
    expect((await sweepFixLive(failing.deps)).live).toBe(1)
  })

  it('a fix checked on the last tick is read again on the next, so a deploy and its fix go live together', async () => {
    // fix-verifier runs every 10 minutes and a tick can start some seconds early. With a longer wait
    // every second tick skipped the fix: its deploy was listed while it still read "not live yet".
    let before = ''
    const { deps } = fakeDeps({ readMergedAttempts: async (_since, recheckBefore) => ((before = recheckBefore), []) })
    await sweepFixLive(deps)
    const lastTick = deps.now.getTime() - 10 * 60_000 + 30_000
    expect(Date.parse(before)).toBeGreaterThan(lastTick)
  })

  it('with no known merge commit, waits and checks again later', async () => {
    const { deps, updates } = fakeDeps({ githubMergeSha: async () => null })
    const summary = await sweepFixLive(deps)
    expect(summary.unknownMerge).toBe(1)
    expect(Object.keys(updates[0].patch)).toEqual(['live_checked_at'])
  })

  it('the bug then says Live, with when, on the list and the bug page alike', () => {
    const state = deriveBugState({
      report: { status: 'fixed' } as never,
      truth: { state: 'resolved' } as never,
      attempts: [{ id: 'a', report_id: 'r', pr_url: attempt5b386672.pr_url, pr_number: 1214, pr_state: 'merged', merged_at: attempt5b386672.merged_at, live_at: '2026-11-21T15:37:00Z' }],
    })
    expect(state.state).toBe('live')
    expect(state.live_since).toBe('2026-11-21T15:37:00Z')
    // In the owner's day (JST) that is 22 Nov, as the done-criterion reads.
    expect(new Date(state.live_since!).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Tokyo' })).toBe('22 Nov')
  })

  it('without proof the bug stays Merged', () => {
    const state = deriveBugState({
      report: { status: 'fixed' } as never,
      truth: { state: 'resolved' } as never,
      attempts: [{ id: 'a', report_id: 'r', pr_url: attempt5b386672.pr_url, pr_number: 1214, pr_state: 'merged', merged_at: attempt5b386672.merged_at }],
    })
    expect(state.state).toBe('merged')
    expect(state.live_since).toBeUndefined()
  })
})

describe('firstLiveDeploy', () => {
  const d = (at: string, commit: string): DeployEvidence => ({ at, commit, source: 'workflow_run' })
  const merged = '2026-11-21T10:00:00Z'

  it('an exact match needs no GitHub call; deploys before the merge never count', async () => {
    const deploys = [d('2026-11-21T09:00:00Z', 'aaaaaaa1'), d('2026-11-21T10:05:00Z', 'merge001')]
    expect(await firstLiveDeploy('merge001', merged, deploys, null)).toEqual(deploys[1])
  })

  it('finds the first later deploy that contains the merge by binary search', async () => {
    const deploys = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((c, i) => d(`2026-11-21T1${i}:30:00Z`, `${c}xxxxxxx`))
    // c3 onwards contain the merge (a cancelled deploy skipped the merge commit itself).
    const contains = async (head: string) => ['c3', 'c4', 'c5', 'c6'].some((c) => head.startsWith(c))
    expect((await firstLiveDeploy('merge001', merged, deploys, contains))?.commit).toBe('c3xxxxxxx')
  })

  it('stops when GitHub cannot say, and never guesses', async () => {
    const deploys = [d('2026-11-21T11:00:00Z', 'c1xxxxxxx')]
    expect(await firstLiveDeploy('merge001', merged, deploys, async () => null)).toBeNull()
  })

  it('none yet when the newest deploy does not contain it', async () => {
    const deploys = [d('2026-11-21T11:00:00Z', 'c1xxxxxxx'), d('2026-11-21T12:00:00Z', 'c2xxxxxxx')]
    let calls = 0
    expect(await firstLiveDeploy('merge001', merged, deploys, async () => (calls++, false))).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('deploy workflow runs (glot.it: GitHub Actions to S3 and CloudFront)', () => {
  const job = (over: Partial<CiJobRow>): CiJobRow => ({
    project_id: 'glot',
    run_id: 1,
    run_attempt: 1,
    workflow_name: 'Deploy to S3 + CloudFront',
    event: 'push',
    head_branch: 'main',
    head_sha: '33fac61970000000000000000000000000000000',
    status: 'completed',
    conclusion: 'success',
    completed_at: '2026-12-01T03:40:40Z',
    // Read after the run completed: every job of the run is stored.
    run_updated_at: '2026-12-01T03:40:41Z',
    ...over,
  })

  it('counts app deploys, never docs, preview or edge-function-only ones', () => {
    expect(isAppDeployWorkflow('Deploy to S3 + CloudFront')).toBe(true)
    expect(isAppDeployWorkflow('Build & Deploy → kensaur.us/yen-yen')).toBe(true)
    expect(isAppDeployWorkflow('Deploy Edge Functions')).toBe(false)
    expect(isAppDeployWorkflow('Deploy Docs Site')).toBe(false)
    expect(isAppDeployWorkflow('CI')).toBe(false)
  })

  it('a run counts when its deploy job passed and nothing failed, on main from a push', () => {
    const runs = deployRunsFromJobs([
      job({ run_id: 1, job_name: 'Build & Deploy' }),
      job({ run_id: 1, job_name: 'Notify', conclusion: 'skipped' }),
      job({ run_id: 2, conclusion: 'failure' }),
      job({ run_id: 3, head_branch: 'feature/x' }),
      job({ run_id: 4, event: 'pull_request' }),
      job({ run_id: 5, status: 'in_progress', conclusion: null }),
    ])
    expect(runs.map((r) => r.run_id)).toEqual(['1'])
  })

  it("the repo's own default branch counts like main, under any name; a branch where work is gathered does not", () => {
    const on = (head_branch: string, on_default_branch: boolean) => deployRunsFromJobs([job({ head_branch, on_default_branch })]).length
    expect(on('trunk', true)).toBe(1)
    expect(on('release/app', true)).toBe(1)
    // The same name in a repo that ships from another branch.
    expect(on('trunk', false)).toBe(0)
    // Main keeps counting where the default branch has another name.
    expect(on('main', false)).toBe(1)
    // A deploy from develop is a test environment in most repos: it must not say that a fix is live.
    for (const name of ['develop', 'dev', 'development', 'Staging', 'integration']) expect(on(name, true)).toBe(0)
  })

  it('a run whose deploy job was skipped is no deploy, and the deploy is when that job finished', () => {
    const build = (over: Partial<CiJobRow>) => job({ run_id: 9, job_name: 'Build', completed_at: '2026-12-01T03:30:00Z', ...over })
    const ship = (over: Partial<CiJobRow>) => job({ run_id: 9, job_name: 'Deploy to S3', completed_at: '2026-12-01T03:40:00Z', ...over })
    expect(deployRunsFromJobs([build({}), ship({ conclusion: 'skipped' })])).toEqual([])
    expect(deployRunsFromJobs([build({ completed_at: '2026-12-01T03:45:00Z' }), ship({})])[0]?.completed_at).toBe('2026-12-01T03:40:00Z')
    // glot.it's one job, "Build & Deploy".
    expect(deployRunsFromJobs([job({ job_name: 'Build & Deploy' })])).toHaveLength(1)
  })

  it('a run counts only after its jobs were read once it completed, and then it is live when the run ended', () => {
    // Solo Boss, 2026-12-17: read at 11:03 while it ran (2 jobs started), then those two finished by
    // one-job re-reads. Nothing says the run's jobs are all stored, so it is no deploy yet.
    const at = (job_name: string, completed_at: string, over: Partial<CiJobRow> = {}) =>
      job({ run_id: 50, workflow_name: 'Deploy backend to AWS Lambda', event: 'workflow_run', job_name, completed_at, run_updated_at: null, ...over })
    const partial = [at('Apply Prisma migrations', '2026-12-17T11:02:39Z'), at('Phase S invariance gate / Filed-period figures unchanged', '2026-12-17T11:05:00Z')]
    expect(deployRunsFromJobs(partial)).toEqual([])
    // The list read after the run completed stores all four jobs with the run's end.
    const end = { run_updated_at: '2026-12-17T11:15:38Z' }
    const full = [
      at('Apply Prisma migrations', '2026-12-17T11:02:39Z', end),
      at('Phase S invariance gate / Filed-period figures unchanged', '2026-12-17T11:05:00Z', end),
      at('Build & push Lambda image', '2026-12-17T11:13:12Z', end),
      at('Update Lambda & smoke test', '2026-12-17T11:15:38Z', end),
    ]
    expect(deployRunsFromJobs(full)).toMatchObject([{ run_id: '50', completed_at: '2026-12-17T11:15:38Z' }])
    // A failed later job, once stored, means no deploy.
    expect(deployRunsFromJobs([...full.slice(0, 3), at('Update Lambda & smoke test', '2026-12-17T11:15:38Z', { ...end, conclusion: 'failure' })])).toEqual([])
    // tsumagoi, 2026-12-17: read live at 02:07:33, when Build ended. Jobs named for shipping decide it
    // ("Deploy (S3 + CloudFront)", and "Sentry release (deploy marker)" by the same pattern): the last one ended 02:19:26.
    const ts = (job_name: string, completed_at: string) => job({ run_id: 51, job_name, completed_at, run_updated_at: '2026-12-17T02:19:26Z' })
    expect(deployRunsFromJobs([ts('Build (no deploy credentials)', '2026-12-17T02:07:33Z'), ts('Deploy (S3 + CloudFront)', '2026-12-17T02:15:38Z'), ts('Sentry release (deploy marker)', '2026-12-17T02:19:26Z')])[0]?.completed_at).toBe('2026-12-17T02:19:26Z')
  })

  it('mirrors each new deployed commit once, with no version (Home compares versions, never a sha)', () => {
    const runs = deployRunsFromJobs([job({ run_id: 1 }), job({ run_id: 2, completed_at: '2026-12-01T04:00:00Z' })])
    const rows = newDeployObservations(runs, [])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ source: 'workflow_run', environment: 'production', observed_version: null, observed_commit: '33fac61970000000000000000000000000000000' })
    expect(newDeployObservations(runs, [{ project_id: 'glot', observed_commit: '33fac61970000000000000000000000000000000' }])).toEqual([])
  })

  it('only production deploys with a commit prove a fix live', () => {
    const ev = liveEvidence([
      { observed_at: '2026-12-01T00:00:00Z', observed_commit: 'abc1234', source: 'workflow_run', environment: 'production', ok: true },
      { observed_at: '2026-12-01T00:01:00Z', observed_commit: 'abc1235', source: 'github_deployment', environment: 'preview', ok: true },
      { observed_at: '2026-12-01T00:02:00Z', observed_commit: null, source: 'version_json', environment: null, ok: true },
      { observed_at: '2026-12-01T00:03:00Z', observed_commit: 'abc1236', source: 'sdk_heartbeat', environment: null, ok: true },
    ])
    expect(ev.map((e) => e.commit)).toEqual(['abc1234'])
  })
})

describe('fix-verifier wiring', () => {
  it('checks the least recently checked merged fixes first, so none starves below the newest batch', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-verifier/index.ts'), 'utf8')
    expect(src).toContain(".order('live_checked_at', { ascending: true, nullsFirst: true })")
    expect(src).toContain('const live = body.fixAttemptId ? null : await runFixLive(db)')
  })
})

describe('a fix to a server function or the database', () => {
  const FN = 'supabase/functions/htttg-chat/index.ts'
  const SQL = 'supabase/migrations/20261220100000_add_notes.sql'
  const fnDeploy: DeployEvidence = { at: '2026-11-21T15:50:00Z', commit: MERGE_1217, source: 'workflow_run' }
  const run = async (files: string[] | null, over: Partial<FixLiveDeps> = {}) => {
    const { deps, updates } = fakeDeps({ fixFiles: async () => files, ...over })
    const summary = await sweepFixLive(deps)
    return { summary, patch: updates[0].patch }
  }

  it('lets-talk b1f4aa76: a website deploy does not prove a function', async () => {
    const { summary, patch } = await run([FN, 'supabase/functions/htttg-chat/prompt_test.ts', 'docs/chat.md'])
    expect(summary).toMatchObject({ live: 0, waiting: 1 })
    expect(patch).not.toHaveProperty('live_at')
    // Kept, so the bug can say why.
    expect(patch.files_changed).toContain(FN)
  })

  it('is live when a function deploy contains it, and no website deploy is needed', async () => {
    const { patch } = await run([FN], { readDeploys: async () => [], readFunctionDeploys: async () => [fnDeploy] })
    expect(patch).toMatchObject({ live_at: fnDeploy.at, live_source: 'workflow_run' })
  })

  it('a migration is live when the database lists it, never before the merge', async () => {
    expect((await run([SQL])).summary.live).toBe(0)
    const listed = await run([SQL], { readDeploys: async () => [], migrationsAppliedAt: async (_p, files) => (files.length === 1 && files[0] === SQL ? '2026-11-20T00:00:00Z' : null) })
    expect(listed.patch).toMatchObject({ live_at: attempt5b386672.merged_at, live_source: 'database' })
  })

  it('with several parts it is live when the last one is', async () => {
    const files = ['src/App.tsx', FN, SQL]
    const applied = { migrationsAppliedAt: async () => '2026-11-22T00:00:00Z' }
    expect((await run(files, applied)).summary.live).toBe(0)
    expect((await run(files, { ...applied, readFunctionDeploys: async () => [fnDeploy] })).patch.live_at).toBe('2026-11-22T00:00:00Z')
  })

  it('never guesses when nobody can say what the fix changed', async () => {
    const { summary, patch } = await run(null)
    expect(summary.waiting).toBe(1)
    expect(patch).not.toHaveProperty('files_changed')
  })

  it('tests, documents and workflow files leave the app deploy as the proof', () => {
    expect(fixParts(['src/a.test.ts', 'README.md', '.github/workflows/ci.yml'])).toEqual({ functions: false, migrations: [], app: true })
    expect(fixParts(['packages/server/supabase/functions/api/index.ts', 'packages/server/src/__tests__/api.test.ts'])).toEqual({ functions: true, migrations: [], app: false })
    expect(serverPartsNote(['src/a.ts'])).toBeNull()
    expect(serverPartsNote(null)).toBeNull()
  })

  it('counts only a job whose function deploy step ran and worked', () => {
    const job = (step: string, conclusion: string | null = 'success', over: Partial<CiJobRow> = {}): CiJobRow => ({
      project_id: 'p', run_id: 1, workflow_name: 'Deploy Edge Functions', job_name: 'Deploy changed Edge Functions', event: 'push', head_branch: 'main',
      head_sha: MERGE_1217, status: 'completed', conclusion: 'success', completed_at: '2026-11-21T15:50:00Z', steps: [{ name: step, conclusion }], ...over,
    })
    const count = (...jobs: CiJobRow[]) => functionDeploysFromJobs(jobs).length
    expect(functionDeploysFromJobs([job('Deploy each function')])).toEqual([fnDeploy])
    expect(count(job('Deploy edge functions'))).toBe(1)
    expect(count(job('Deploy each function', 'skipped'), job('Tell Mushi Mushi the edge function deploy failed'), job('Deploy CloudFront SPA response function'), job('Update Lambda function code'))).toBe(0)
    expect(count(job('Deploy each function', 'success', { head_branch: 'fix/x' }), job('Deploy each function', 'success', { steps: null }))).toBe(0)
  })

  it('the bug says what an app release does not prove', () => {
    const line = (files: string[]) => deriveBugState({
      report: { status: 'fixed' } as never,
      truth: { state: 'resolved' } as never,
      attempts: [{ id: 'a', report_id: 'r', pr_url: attempt5b386672.pr_url, pr_number: 372, pr_state: 'merged', merged_at: attempt5b386672.merged_at, files_changed: files }],
    }).line
    expect(line([FN])).toContain('It changes a server function. An app release does not deploy that')
    expect(line(['src/App.tsx'])).toContain('has not seen it in production yet')
  })
})
