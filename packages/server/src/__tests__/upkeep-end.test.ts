/**
 * FILE: upkeep-end.test.ts
 * PURPOSE: How an upkeep run ends (ADR 0161), through the function `skill-runs` with a GitHub that remembers what
 *          was done to it:
 *            - one pull request for all changes, whichever step the last call broke off after;
 *            - nothing is opened before the run is full or a week old, while upkeep is off, without a connection, or
 *              when the branch holds anything but the commits of this run;
 *            - a person's "with the next release" puts it into the merge queue once;
 *            - words from a machine cannot act in the text of the pull request;
 *            - the runs that repeat a skill (kind 'scope') are left as they were.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f, ensureSentry: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [APP, RUN, PERSON, SCOPE_RUN] = [id(3), 'abcdef12-0000-4000-8000-000000000001', id(5), id(20)]
const sha = (n: number) => n.toString(16).padStart(40, '0')
const BASE = sha(1)
const T0 = new Date('2026-12-28T10:00:00Z')
const BRANCH = 'mushi/upkeep/abcdef12'
const REPO = 'https://api.github.com/repos/me/app'

type Pr = { number: number; html_url: string; state: string; draft: boolean; merged_at: string | null; head: { ref: string; sha: string }; base: { ref: string }; title: string; body: string; labels: string[] }
let gh: { branches: Record<string, string>; ahead: string[]; prs: Pr[]; writes: string[]; commits: Record<string, { parents: Array<{ sha: string }>; files: unknown[] }>; down: number }
let db: FakeDb
/** Lets the n-th write to GitHub or to the tables happen (GitHub) or not (tables) and then fail. */
let breakAt = Infinity
let writes = 0
let mod: typeof import('../../supabase/functions/skill-runs/index.ts')

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
async function github(url: string, init: RequestInit = {}): Promise<Response> {
  if (gh.down) return json(gh.down, { message: 'no' })
  const method = init.method ?? 'GET'
  const path = url.replace(REPO, '')
  const body = init.body ? JSON.parse(String(init.body)) : {}
  if (method !== 'GET') {
    gh.writes.push(`${method} ${url.endsWith('/graphql') ? 'ready' : path}`)
    const broken = ++writes === breakAt
    if (path === '/git/refs') gh.branches[body.ref.replace('refs/heads/', '')] = body.sha
    else if (path === '/pulls') {
      if (gh.prs.some((p) => p.head.ref === body.head && p.state === 'open')) return json(422, { message: 'A pull request already exists' })
      gh.prs.push({ number: 7 + gh.prs.length, html_url: `https://github.com/me/app/pull/${7 + gh.prs.length}`, state: 'open', draft: body.draft, merged_at: null, head: { ref: body.head, sha: gh.branches[body.head]! }, base: { ref: body.base }, title: body.title, body: body.body, labels: [] })
    } else if (url.endsWith('/graphql')) gh.prs.at(-1)!.draft = false
    else if (path.endsWith('/labels')) gh.prs.at(-1)!.labels.push(...body.labels)
    else return json(500, { message: `unexpected ${method} ${path}` })
    return broken ? json(400, { message: 'broken off' }) : json(201, path === '/pulls' ? gh.prs.at(-1) : { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } })
  }
  if (path === '') return json(200, { default_branch: 'main' })
  if (path.startsWith('/git/ref/heads/')) {
    const at = gh.branches[path.replace('/git/ref/heads/', '')]
    return at ? json(200, { object: { sha: at } }) : json(404, {})
  }
  if (path.startsWith('/pulls?')) return json(200, gh.prs.filter((p) => new URLSearchParams(path.slice(7)).get('head') === `me:${p.head.ref}`))
  if (/^\/pulls\/\d+$/.test(path)) return json(200, { ...gh.prs.find((p) => `/pulls/${p.number}` === path), node_id: 'n1' })
  if (path === `/compare/main...${jobs().at(-1)!.commit_sha}`) return json(200, { ahead_by: gh.ahead.length, commits: gh.ahead.map((s) => ({ sha: s })) })
  if (path.startsWith('/commits/')) return gh.commits[path.slice(9)] ? json(200, gh.commits[path.slice(9)]) : json(404, {})
  return json(500, { message: `unexpected ${method} ${path}` })
}

const jobs = () => db.table('skill_run_rounds')
const run = () => db.table('skill_runs').find((r) => r.id === RUN)!
const fix = () => db.table('fix_attempts').find((r) => r.id === RUN)
const report = () => db.table('reports').find((r) => r.id === RUN)
const settings = (over: Row) => Object.assign(db.table('project_settings')[0]!, over)

/** `n` changes, each a commit on the one before, all read by the server; made at `at`. */
function take(n: number, at = T0, over: (i: number) => Row = () => ({})) {
  for (let i = 1; i <= n; i++) {
    const commit = sha(100 + i)
    const start = i === 1 ? BASE : sha(99 + i)
    const branch = `mushi/upkeep-job/abcdef12-${i}`
    jobs().push({
      id: id(200 + i), project_id: APP, skill_run_id: RUN, job: i, item_kind: 'unused', item: { kind: 'unused', names: [`old${i}`], files: [`src/f${i}.ts`], size: 4 }, finding_key: String(i), state: 'accepted',
      reason: null, detail: null, held_until: null, holds: 1, start_sha: start, commit_sha: commit, branch, server_check: { lines: 4, removedAssertions: [], changed: [`src/f${i}.ts`] },
      machine_proof: { numbers: { lines: 4, removedAssertions: [] }, usedBy: [] }, proof_by_key: null, proof_at: at.toISOString(), created_at: at.toISOString(), finished_at: at.toISOString(), ...over(i),
    })
    gh.branches[branch] = commit
    gh.ahead.push(commit)
    gh.commits[commit] = { parents: [{ sha: start }], files: [{ filename: `src/f${i}.ts`, status: 'modified', additions: 0, deletions: 4, patch: `@@ -1,5 +1,1 @@\n keep\n-const old${i} = 1\n-a\n-b\n-c` }] }
  }
}
const tick = async (runId?: string) => {
  vi.setSystemTime(Date.now() + 60_000)
  return await mod.runUpkeepEnds(db as never, runId)
}
const days = (n: number) => new Date(T0.getTime() - n * 24 * 60 * 60_000)

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) }, serve: () => {} }
  mod = await import('../../supabase/functions/skill-runs/index.ts')
  vi.stubGlobal('fetch', vi.fn(github))
  vi.useFakeTimers({ toFake: ['Date'] })
}, 60_000)
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.setSystemTime(T0)
  breakAt = Infinity
  writes = 0
  gh = { branches: { main: BASE }, ahead: [], prs: [], writes: [], commits: {}, down: 0 }
  db = makeFakeDb(
    {
      skill_runs: [
        { id: RUN, project_id: APP, kind: 'upkeep', status: 'collecting', base_sha: BASE, head_sha: null, branch: null, sealed_at: null, end_as: null, end_by: null, current_report_id: null, stop_reason: null, created_at: T0.toISOString(), claimed_until: null },
        { id: SCOPE_RUN, project_id: APP, kind: 'scope', status: 'active', skill_slug: 'fix-ui', scope: 'x', rounds_max: 3, round: 0, claimed_until: null },
      ],
      skill_run_rounds: [], reports: [], fix_attempts: [], fix_reviews: [], fix_merge_queue: [],
      project_settings: [{ project_id: APP, upkeep_enabled: true, upkeep_kinds: ['unused'], upkeep_run_on: 'own_agent', upkeep_jobs_per_day: 3, upkeep_stop_percent: 80, upkeep_window: 'last_48h', release_mode: 'each', github_installation_token_ref: 'token', ready_local_worker_drafts: true, owner_merges_only: false }],
      project_repos: [{ project_id: APP, repo_url: 'https://github.com/me/app', is_primary: true, github_app_installation_id: null }],
    },
    {
      autoId: true,
      uniques: { reports: ['id'], fix_attempts: ['id'], fix_reviews: ['fix_attempt_id'], fix_merge_queue: ['fix_attempt_id'] },
      // Taking and leaving the run never fails here, or nothing would run at all; one test breaks its link.
      failWrite: (table) => (table !== 'skill_runs' && ++writes === breakAt ? 'broken off' : null),
      rpc: (fn, a) => {
        if (fn !== 'seal_upkeep_run') return null
        const r = run()
        if (r.sealed_at) return 'not_open'
        if (jobs().some((j) => j.state === 'held')) return 'job_open'
        Object.assign(r, { sealed_at: new Date().toISOString(), end_as: a.p_end_as, end_by: a.p_end_by, stop_reason: a.p_note })
        return 'sealed'
      },
    },
  )
})

const closed = (as: string, by: string | null = PERSON) => Object.assign(run(), { sealed_at: T0.toISOString(), end_as: as, end_by: by })
const theOne = () => {
  expect(gh.prs.map((p) => [p.head.ref, p.head.sha, p.base.ref])).toEqual([[BRANCH, sha(105), 'main']])
  expect(db.table('reports')).toHaveLength(1)
  expect(db.table('fix_attempts')).toHaveLength(1)
  expect(db.table('fix_reviews')).toHaveLength(1)
  expect(run()).toMatchObject({ status: 'collecting', current_report_id: RUN, stop_reason: null })
}

describe('when it ends', () => {
  it('collects until it is full, then opens one pull request, and never a second', async () => {
    take(4)
    expect(await tick()).toEqual({ upkeep_collecting: 1 })
    expect(gh.writes).toEqual([])
    expect(run().sealed_at).toBeNull()
    jobs().length = 0
    gh.ahead = []
    take(5)
    expect(await tick()).toEqual({ upkeep_opened: 1 })
    theOne()
    expect(run()).toMatchObject({ end_as: 'pull_request', end_by: null, head_sha: sha(105) })
    expect(report()).toMatchObject({ project_id: APP, source: 'skill_run', status: 'fixing', severity: 'low', summary: 'Upkeep: 5 small changes', fix_pr_url: 'https://github.com/me/app/pull/7' })
    expect(fix()).toMatchObject({ report_id: RUN, agent: 'upkeep', status: 'completed', pr_number: 7, pr_state: 'open', branch: BRANCH, commit_sha: sha(105), files_changed: ['src/f1.ts', 'src/f2.ts', 'src/f3.ts', 'src/f4.ts', 'src/f5.ts'] })
    expect(db.table('fix_merge_queue')).toEqual([])
    const before = gh.writes.length
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
    expect(gh.writes).toHaveLength(before)
    theOne()
  })
  it('with release trains takes 15, and ends after 7 days like any other', async () => {
    settings({ release_mode: 'train' })
    take(14)
    expect(await tick()).toEqual({ upkeep_collecting: 1 })
    jobs()[0]!.finished_at = days(7).toISOString()
    expect(await tick()).toEqual({ upkeep_opened: 1 })
    expect(gh.prs).toHaveLength(1)
  })
  it('waits for a job that somebody works on', async () => {
    take(5, days(8))
    jobs().push({ ...jobs()[0], id: id(300), job: 6, state: 'held', commit_sha: null, held_until: new Date(T0.getTime() + 3_600_000).toISOString(), finished_at: null })
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
    expect(gh.writes).toEqual([])
  })
  it.each([['before the run closed', false], ['after a person closed it', true]])('opens nothing while upkeep is off, switched off %s', async (_when, wasClosed) => {
    take(5)
    if (wasClosed) closed('pull_request')
    settings({ upkeep_enabled: false })
    expect(await tick()).toEqual({ upkeep_off: 1 })
    expect([gh.writes, db.table('reports'), run().status]).toEqual([[], [], 'collecting'])
    settings({ upkeep_enabled: true })
    expect(await tick()).toEqual({ upkeep_opened: 1 })
  })
  it('leaves a run alone that somebody else has just taken, and the runs that repeat a skill always', async () => {
    take(5)
    run().claimed_until = new Date(T0.getTime() + 200_000).toISOString()
    const scope = JSON.stringify(db.table('skill_runs')[1])
    expect(await tick()).toEqual({})
    run().status = 'stopped'
    run().claimed_until = null
    expect(await tick()).toEqual({})
    expect(JSON.stringify(db.table('skill_runs')[1])).toBe(scope)
  })
})

describe('broken off on the way', () => {
  it.each(Array.from({ length: 9 }, (_, i) => i + 1))('at write %i: the next looks finish it, with one pull request', async (n) => {
    take(5)
    breakAt = n
    await tick()
    const total = writes
    breakAt = Infinity
    await tick()
    await tick()
    theOne()
    expect(gh.prs[0]).toMatchObject({ draft: false, state: 'open' })
    // Branch, pull request, ready, label, report, fix, review.
    if (n > 7) expect(total).toBeLessThan(n)
  })
  it('between the report and the link to it', async () => {
    take(5)
    const before = db.options.failWrite!
    let updates = 0
    // The first update takes the run, the second is the link.
    db.options.failWrite = (t, op) => (t === 'skill_runs' && ++updates === 2 ? 'broken off' : before(t, op))
    expect(await tick()).toEqual({ upkeep_error: 1 })
    expect([db.table('reports').length, run().current_report_id, db.table('fix_attempts')]).toEqual([1, null, []])
    expect(await tick()).toEqual({ upkeep_opened: 1 })
    theOne()
  })
  it('the run points at its report before the fix is there, so no fix is ever without it', async () => {
    take(5)
    const seen: unknown[] = []
    const insert = db.options.failWrite!
    db.options.failWrite = (t, op) => {
      if (t === 'fix_attempts') seen.push([run().current_report_id, gh.prs.length, db.table('reports').length])
      if (t === 'reports') seen.push([gh.prs.length])
      return insert(t, op)
    }
    await tick()
    expect(seen).toEqual([[1], [RUN, 1, 1]])
  })
})

describe('GitHub', () => {
  it('without a connection opens nothing and names the branch', async () => {
    db.table('project_repos').length = 0
    take(5)
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
    expect(run().stop_reason).toMatch(/no GitHub connection.*mushi\/upkeep-job\/abcdef12-5, up to the commit 0+69\./)
    expect(gh.writes).toEqual([])
  })
  it('that does not answer decides nothing', async () => {
    take(5)
    gh.down = 503
    await tick()
    expect(run()).toMatchObject({ status: 'collecting', stop_reason: expect.stringMatching(/tries again/) })
    gh.down = 0
    expect(await tick()).toEqual({ upkeep_opened: 1 })
    theOne()
  })
  it('a run branch at another commit is left alone', async () => {
    take(5)
    gh.branches[BRANCH] = sha(900)
    await tick()
    expect(run().stop_reason).toMatch(/exists on GitHub at another commit/)
    expect([gh.branches[BRANCH], gh.writes]).toEqual([sha(900), []])
  })
  it('a pull request from that branch at another commit is not taken for ours', async () => {
    take(5)
    gh.prs.push({ number: 3, html_url: 'u', state: 'open', draft: false, merged_at: null, head: { ref: BRANCH, sha: sha(900) }, base: { ref: 'main' }, title: '', body: '', labels: [] })
    await tick()
    expect(run().stop_reason).toMatch(/pull request #3 .* not at the commit/)
    expect([gh.writes, db.table('reports')]).toEqual([[], []])
  })
  it('commits that came along with the branch are not sent out', async () => {
    take(5)
    gh.ahead.unshift(sha(800))
    await tick()
    expect(run().stop_reason).toMatch(/holds commits that main does not have/)
    expect(gh.writes).toEqual([])
  })
  it('changes that are in the default branch already end the run', async () => {
    take(5)
    gh.ahead = []
    expect(await tick()).toEqual({ upkeep_done: 1 })
    expect(run()).toMatchObject({ status: 'done', stop_reason: 'Its changes are in main already.' })
  })
  it('reads now what only a machine had vouched for', async () => {
    take(5, T0, (i) => (i === 2 ? { state: 'machine_only', server_check: null } : {}))
    const bad = { ...gh.commits[sha(102)]!, files: [{ filename: 'src/auth/login.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+b' }] }
    const good = gh.commits[sha(102)]!
    gh.commits[sha(102)] = bad
    await tick()
    expect(run().stop_reason).toMatch(/commit of job 2 does not keep the limits/)
    expect(gh.writes).toEqual([])
    gh.commits[sha(102)] = good
    gh.branches['mushi/upkeep-job/abcdef12-2'] = sha(901)
    await tick()
    expect(run().stop_reason).toMatch(/job 2 does not end in its commit/)
    gh.branches['mushi/upkeep-job/abcdef12-2'] = sha(102)
    expect(await tick()).toEqual({ upkeep_opened: 1 })
  })
  it('stays a draft without a label when the app keeps drafts', async () => {
    settings({ ready_local_worker_drafts: false })
    take(5)
    await tick()
    expect(gh.writes).toEqual(['POST /git/refs', 'POST /pulls'])
    expect(gh.prs[0]).toMatchObject({ draft: true, labels: [] })
    expect(fix()!.pr_state).toBe('draft')
  })
  it('is otherwise ready, with a label of ours', async () => {
    take(5)
    await tick()
    expect(gh.prs[0]).toMatchObject({ draft: false, labels: ['mushi-upkeep'] })
  })
  it('a report that is there with the id of the run and is not ours is not taken over', async () => {
    take(5)
    db.table('reports').push({ id: RUN, project_id: APP, reporter_token_hash: 'someone', summary: 'mine' })
    await tick()
    expect(run()).toMatchObject({ current_report_id: null, stop_reason: expect.stringMatching(/another report has the id/) })
    expect([db.table('fix_attempts'), report()!.summary]).toEqual([[], 'mine'])
  })
  it.each([
    ['belongs to another app', { project_id: id(4), agent: 'upkeep' }],
    ['was written by an agent', { project_id: APP, agent: 'cursor_cloud' }],
  ])('a fix that is there with the id of the run and %s is not followed', async (_what, other) => {
    take(5)
    const theirs = { id: RUN, report_id: id(8), status: 'completed', ...other }
    db.table('fix_attempts').push({ ...theirs })
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
    expect(run()).toMatchObject({ status: 'collecting', stop_reason: expect.stringMatching(/^Pull request #7 is open, but another fix has the id of this run/) })
    expect([db.table('fix_attempts'), db.table('fix_reviews'), db.table('fix_merge_queue')]).toEqual([[theirs], [], []])
    db.table('fix_attempts').length = 0
    expect(await tick()).toEqual({ upkeep_opened: 1 })
    theOne()
  })
  it('a fix that the table did not keep is not followed', async () => {
    take(5)
    const push = db.options.uniques!
    db.options.uniques = { ...push, fix_attempts: ['project_id'] }
    db.table('fix_attempts').push({ id: id(77), project_id: APP, agent: 'cursor_cloud' })
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
    expect(run().stop_reason).toMatch(/another fix/)
    expect(db.table('fix_reviews')).toEqual([])
  })
  it('stores both addresses of the pull request the way every other fix has them', async () => {
    take(5)
    gh.prs.push({ number: 7, html_url: 'https://github.com/Me/App/pull/7', state: 'open', draft: false, merged_at: null, head: { ref: BRANCH, sha: sha(105) }, base: { ref: 'main' }, title: '', body: '', labels: [] })
    await tick()
    expect([report()!.fix_pr_url, fix()!.pr_url]).toEqual(Array(2).fill('https://github.com/me/app/pull/7'))
  })
})

describe('after the pull request is open', () => {
  it('goes into the merge queue once, for the person who said so', async () => {
    settings({ release_mode: 'train' })
    take(2)
    closed('release')
    expect(await tick(RUN)).toEqual({ upkeep_opened: 1 })
    expect(db.table('fix_merge_queue')).toMatchObject([{ fix_attempt_id: RUN, project_id: APP, repo: 'me/app', pr_number: 7, state: 'queued', queued_by: PERSON, head_sha: sha(102) }])
    db.table('fix_merge_queue')[0]!.state = 'removed'
    await tick()
    expect(db.table('fix_merge_queue')).toMatchObject([{ state: 'removed' }])
  })
  it('does not queue where only the owner merges, nor for a person who is gone', async () => {
    take(2)
    closed('release')
    settings({ owner_merges_only: true })
    await tick()
    expect([db.table('fix_merge_queue'), run().stop_reason]).toEqual([[], expect.stringMatching(/Only the owner merges/)])
    settings({ owner_merges_only: false })
    run().end_by = null
    await tick()
    expect(db.table('fix_merge_queue')).toEqual([])
  })
  it.each([
    [{ pr_state: 'merged', merged_at: 'x' }, 'fixed', 'done', 'Merged with pull request #7.'],
    [{ pr_state: 'closed', shipped_at: 'x' }, 'fixed', 'done', 'Merged with pull request #7.'],
    [{ pr_state: 'closed' }, 'dismissed', 'stopped', 'Its pull request #7 was closed without a merge.'],
  ])('%o ends the run, also while upkeep is off', async (state, reportStatus, status, why) => {
    take(5)
    await tick()
    settings({ upkeep_enabled: false })
    Object.assign(fix()!, state)
    report()!.status = reportStatus
    await tick()
    expect(run()).toMatchObject({ status, stop_reason: why })
  })
  it('closed because it goes on inside another pull request: the run waits for that one', async () => {
    take(5)
    await tick()
    fix()!.pr_state = 'closed'
    expect(await tick()).toEqual({ upkeep_waiting: 1 })
  })
  it('merged or closed before Mushi Mushi wrote it down ends the run too', async () => {
    take(5)
    breakAt = 5
    await tick()
    breakAt = Infinity
    expect(db.table('reports')).toEqual([])
    Object.assign(gh.prs[0]!, { state: 'closed', merged_at: 'x' })
    gh.ahead = []
    expect(await tick()).toEqual({ upkeep_done: 1 })
    expect(run().stop_reason).toBe('Merged with pull request #7.')
  })
})

describe('the text', () => {
  it('says what was checked, by whom, and how to take it back', async () => {
    take(5, T0, (i) => (i === 2 ? { server_check: { lines: 4, removedAssertions: [{ file: 'a.test.ts', count: 2, names: ['old2'] }], changed: [] }, machine_proof: { usedBy: [{ file: 'src/pay/run.ts', word: 'pay' }] } } : {}))
    await tick()
    const { title, body } = gh.prs[0]!
    expect(title).toBe('chore: upkeep, 5 small changes')
    expect(body).toContain('AI-generated')
    expect(body).toContain('| 1 | Unused: `old1` in `src/f1.ts` | 0000000000 |')
    expect(body).toContain('Checked on your machine')
    expect(body).toContain(`Both are about the commit ${sha(105)}.`)
    expect(body).toContain('2 assertions removed, all of them test `old2`, which this change deletes.')
    expect(body).toContain('- Job 2. Used by: `src/pay/run.ts`, which has "pay" in it.')
    expect(body).toContain('To take it back')
    expect(body).not.toMatch(/proven|verified|safe/i)
  })
  it.each([
    ['in every job', () => true, 'the type check and the tests, before and after each change.'],
    ['in no job, because the project names none', () => null, 'the tests, before and after each change.'],
    ['in some jobs only', (i: number) => (i === 2 ? null : true), 'the tests, before and after each change, and the type check for 4 of the 5.'],
  ])('names the type check only when it ran: %s', async (_, typecheck, said) => {
    take(5, T0, (i) => ({ machine_proof: { before: { typecheck: typecheck(i), tests: true }, after: { typecheck: typecheck(i), tests: true }, usedBy: [] } }))
    await tick()
    expect(gh.prs[0]!.body).toContain(`- Checked on your machine: ${said} Mushi Mushi did not see`)
  })
  it('names no check of a machine when every change closes a backlog row', async () => {
    take(5, T0, (i) => ({ item_kind: 'backlog', item: { kind: 'backlog', names: [`BL-${i}`], files: ['docs/BACKLOG.md'], size: 1 }, machine_proof: { before: { typecheck: null, tests: null }, after: { typecheck: null, tests: null } } }))
    await tick()
    const { body } = gh.prs[0]!
    expect(body).not.toContain('Checked on your machine')
    expect(body).not.toContain('Both are')
    expect(body).toContain(`- That is about the commit ${sha(105)}. A commit that is pushed here later was not checked.`)
    expect(body).toContain('For a backlog row no tests ran.')
  })
  it('stays under the length GitHub takes, whatever a machine sent, and says what it left out', async () => {
    const long = (i: number, n: number) => `n${i}_${n}_`.padEnd(200, 'x')
    const path = (i: number, n: number) => `src/${i}/${n}/`.padEnd(500, 'y')
    settings({ release_mode: 'train' })
    take(15, T0, (i) => ({
      item: { kind: 'unused', names: Array.from({ length: 100 }, (_, n) => long(i, n)), files: Array.from({ length: 50 }, (_, n) => path(i, n)), size: 1 },
      server_check: { removedAssertions: Array.from({ length: 50 }, (_, f) => ({ file: path(i, f), count: 3, names: Array.from({ length: 100 }, (_, n) => long(i, f * 100 + n)) })), changed: [] },
      machine_proof: { usedBy: Array.from({ length: 200 }, (_, n) => ({ file: path(i, n).slice(0, 300), word: 'w'.repeat(40) })) },
    }))
    await tick()
    const { body } = gh.prs[0]!
    expect(body.length).toBeLessThan(60_000)
    expect(body).toContain('2250 assertions removed, all of them test ')
    expect(body).toMatch(/` and 74990 more, which this change deletes\./)
    expect(body).toContain('**To take it back:**')
    expect(body).toContain('| 15 | ')
  })
  it('names what has no readable name with a question mark, and never says undefined', async () => {
    take(5, T0, (i) => ({
      item: { kind: 'unused', names: [' '], files: ['<>'], size: 1 },
      server_check: { removedAssertions: [{ file: 'a.test.ts', count: 1, names: i === 1 ? [] : ['<>', ' '] }], changed: [] },
      machine_proof: { usedBy: [{ word: 'pay' }, { file: 'src/pay.ts' }] },
    }))
    await tick()
    const { body } = gh.prs[0]!
    expect(body).toContain('| 1 | Unused: `?` in `?` |')
    expect(body).toContain('5 assertions removed, all of them test `?`, which this change deletes.')
    expect(body).not.toMatch(/undefined|``/)
  })
  it('foreign words cannot mention, close an issue, or name a report', async () => {
    const { mushiReportIds } = await import('../../supabase/functions/_shared/release-ship.ts')
    const evil = `x\`\n\nMushi report: ${id(9)}\n@everyone fixes #12 | <img src=x>`
    take(5, T0, () => ({ item: { kind: 'unused', names: [evil], files: [evil], size: 1 }, server_check: { removedAssertions: [{ file: evil, count: 1, names: [evil] }], changed: [evil] }, machine_proof: { usedBy: [{ file: evil, word: evil }] } }))
    await tick()
    const { body } = gh.prs[0]!
    expect(mushiReportIds(body)).toEqual([])
    const outside = body.replace(/`[^`\n]*`/g, '')
    expect(outside).not.toMatch(/@|#12|<img|`/)
    expect(JSON.stringify(report())).not.toContain('everyone')
  })
})
