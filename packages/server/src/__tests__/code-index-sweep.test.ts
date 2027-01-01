/**
 * The indexer's sweep and push, sent to its real handler: GitHub is a small
 * fake behind `fetch`, the embedder counts, and the database is in memory.
 */
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FILES, PARTS, codeIndexRpc } from './__stubs__/fake-code-index.ts'
import { FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const Q = '2000000a-0000-4000-8000-000000000000'
const R1 = '1000000b-0000-4000-8000-000000000000'
const R2 = '2000000b-0000-4000-8000-000000000000'
const KEY = 'fake-internal-key'

const h = vi.hoisted(() => {
  const state = {
    db: null as unknown as { from: (t: string) => unknown; rpc: (fn: string, args?: Record<string, unknown>) => unknown },
    env: {} as Record<string, string>,
    served: [] as Array<(req: Request) => Promise<Response>>,
    embedded: [] as string[],
    failEmbed: false,
  }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => state.env[k] }, serve: (fn: (req: Request) => Promise<Response>) => { state.served.push(fn) } }
  return { state, client: { from: (t: string) => state.db.from(t), rpc: (fn: string, args?: Record<string, unknown>) => state.db.rpc(fn, args) } }
})
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (fn: unknown) => fn, sentryHonoErrorHandler: (_e: unknown, c: { json: (b: unknown, s: number) => Response }) => c.json({ ok: false }, 500) }))
vi.mock('../../supabase/functions/_shared/quota.ts', async (original) => ({
  ...(await original<object>()),
  resolveProjectPlan: vi.fn(async () => ({ id: 'pro', feature_flags: { codebase_index_file_cap: plan.cap } })),
}))
vi.mock('../../supabase/functions/_shared/embeddings.ts', async (original) => ({
  ...(await original<object>()),
  createEmbeddingBatch: async (texts: string[]) => {
    if (h.state.failEmbed) throw new Error('embedder down')
    h.state.embedded.push(...texts)
    return texts.map(() => [0.1, 0.2])
  },
}))
const plan = vi.hoisted(() => ({ cap: 1000 }))

await import('../../supabase/functions/webhooks-github-indexer/index.ts')
const indexer = h.state.served.pop()!

/** A repo on GitHub: its files, and how GitHub answers about them. */
interface Repo { files: Record<string, string>; branch: string; head: string; truncated?: boolean; treeStatus?: number }
let github: Record<string, Repo>
let callsLeft: number
let fetched: string[]
/** A file whose text GitHub does not give (404), though the tree lists it. */
let refuse: string | null = null
let db: FakeDb

const idOf = (text: string) => createHash('sha1').update(text).digest('hex')
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': String(callsLeft) } })

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  if (url.endsWith('/rate_limit')) return answer({ resources: { core: { remaining: callsLeft }, graphql: { remaining: callsLeft } } })
  if (url.endsWith('/graphql')) {
    const { query } = JSON.parse(String(init?.body)) as { query: string }
    const all = Object.values(github).flatMap((r) => Object.entries(r.files))
    const repository = Object.fromEntries([...query.matchAll(/(f\d+): object\(oid: "([^"]+)"\)/g)].map(([, name, oid]) => {
      const hit = all.find(([path, text]) => idOf(text) === oid && path !== refuse)
      if (hit) fetched.push(hit[0])
      return [name, hit ? { oid, isBinary: false, isTruncated: false, text: hit[1] } : null]
    }))
    return answer({ data: { repository } })
  }
  const m = /repos\/([^/]+\/[^/]+)(?:\/(git\/trees|branches|contents)\/([^?]+))?/.exec(url)
  const repo = m && github[m[1]!]
  if (!repo) return answer({ message: 'Not Found' }, 404)
  if (!m[2]) return answer({ default_branch: repo.branch })
  if (m[2] === 'branches') return answer({ commit: { sha: repo.head } })
  if (m[2] === 'git/trees') {
    if (repo.treeStatus) return answer({}, repo.treeStatus)
    return answer({ truncated: repo.truncated ?? false, tree: Object.entries(repo.files).map(([path, text]) => ({ path, type: 'blob', size: text.length, sha: idOf(text) })) })
  }
  const path = decodeURIComponent(m[3]!)
  if (repo.files[path] === undefined || path === refuse) return answer({}, 404)
  fetched.push(path)
  return new Response(repo.files[path])
}

const code = (name: string) => `export function ${name}() {\n  return '${name}'\n}\n`
const many = (n: number, dir = 'src') => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/f${i}.ts`, code(`${dir}${i}`)]))
const repoRow = (over: Row = {}): Row => ({
  id: R1, project_id: P, repo_url: 'https://github.com/acme/app', default_branch: 'main', indexing_enabled: true, github_app_installation_id: null,
  index_coverage_state: null, index_swept_at: null, last_index_attempt_at: null, last_index_error: null, commit_sha: null, path_globs: null,
  index_files_indexed: null, index_files_eligible: null, index_tree_truncated: false, index_file_cap: null, index_continue: false, index_files_behind: null, index_gone_held: null, ...over,
})
const repo1 = () => db.table('project_repos')[0]!
const livePaths = () => [...new Set(db.table(PARTS).filter((r) => r.tombstoned_at === null).map((r) => r.file_path as string))].sort()

async function call(body: unknown): Promise<{ status: number; body: Record<string, any> }> {
  const res = await indexer(new Request('https://x.test/webhooks-github-indexer', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() as Record<string, any> }
}
const sweep = () => call({ mode: 'sweep', project_id: P })
const push = (commit: { added?: string[]; modified?: string[]; removed?: string[] }) => call({
  mode: 'push', project_id: P, repo_id: R1, delivery_id: 'd1',
  payload: { ref: 'refs/heads/main', after: github['acme/app']!.head, repository: { name: 'app', owner: { login: 'acme' }, full_name: 'acme/app', default_branch: 'main' }, commits: [{ id: 'c', message: 'x', added: [], modified: [], removed: [], ...commit }] },
})

beforeEach(() => {
  h.state.env = { MUSHI_INTERNAL_CALLER_SECRET: KEY, MUSHI_REPO_INDEX_SWEEP_THROTTLE_MS: '0' }
  h.state.embedded = []
  h.state.failEmbed = false
  plan.cap = 1000
  callsLeft = 5000
  refuse = null
  fetched = []
  github = { 'acme/app': { files: many(3), branch: 'main', head: 'head-1' } }
  db = new FakeDb({ project_repos: [repoRow()], project_settings: [P, Q].map((project_id) => ({ project_id, github_installation_token_ref: 'fake-token' })), codebase_analyze_jobs: [] }, {
    autoId: true, maxRows: 1000, uniques: { [FILES]: ['project_id', 'repo_id', 'file_path'] },
    rpc: (fn, args) => codeIndexRpc(db, fn, args),
  })
  h.state.db = db as never
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

describe('the sweep', () => {
  it('reads what differs, moves the stored commit, and then reads nothing', async () => {
    const res = await sweep()
    expect(res.body.results[0]).toMatchObject({ ok: true })
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts'])
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 0, index_continue: false, index_coverage_state: 'complete', last_index_error: null })
    expect(db.table('codebase_analyze_jobs')).toHaveLength(1)

    fetched = []
    github['acme/app']!.head = 'head-2'
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    await sweep()
    expect(fetched).toEqual(['src/f1.ts'])
    expect(repo1().commit_sha).toBe('head-2')

    fetched = []
    await sweep()
    expect(fetched).toEqual([])
    expect(db.table('codebase_analyze_jobs')).toHaveLength(2)
  })

  it('a run that ends early goes on in the next, and only the last moves the commit', async () => {
    h.state.env.MUSHI_REPO_INDEX_SWEEP_RUN_FILES = '30'
    github['acme/app']!.files = many(70)
    await sweep()
    expect(repo1()).toMatchObject({ commit_sha: null, index_files_behind: 40, index_continue: true, index_coverage_state: 'filling' })
    expect(db.table('codebase_analyze_jobs')).toHaveLength(0)
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ commit_sha: null, index_files_behind: 10, index_continue: true })
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 0, index_continue: false })
    expect((await call({ mode: 'sweep', only: 'unfinished' })).body.swept).toBe(0)
  })

  it('one large repo cannot hold up another: the one that waited longest is first', async () => {
    h.state.env.MUSHI_REPO_INDEX_SWEEP_RUN_FILES = '30'
    github['acme/big'] = { files: many(90), branch: 'main', head: 'b1' }
    db.table('project_repos')[0] = repoRow({ last_index_attempt_at: '2026-12-01T09:00:00.000Z', index_continue: true })
    db.table('project_repos').push(repoRow({ id: R2, project_id: Q, repo_url: 'https://github.com/acme/big', last_index_attempt_at: '2026-12-01T08:00:00.000Z', index_continue: true }))
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1().index_files_behind).toBeNull()
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1().index_files_behind).toBe(0)
  })

  it('a repo whose files had no turn goes on in the next run, not the next day', async () => {
    // 224 new parts and the file list leave 1 of the run's 450 units: the second repo's list takes it.
    github['acme/app']!.files = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`src/f${i}.ts`, Array.from({ length: 8 }, (_, j) => `export function f${i}_${j}() {\n  return ${j}\n}\n`).join('\n')]))
    github['acme/big'] = { files: many(5), branch: 'main', head: 'b1' }
    db.table('project_repos')[0] = repoRow({ last_index_attempt_at: '2026-12-01T08:00:00.000Z', index_continue: true })
    db.table('project_repos').push(repoRow({ id: R2, project_id: Q, repo_url: 'https://github.com/acme/big', last_index_attempt_at: '2026-12-01T09:00:00.000Z', index_continue: true }))
    const big = () => db.table('project_repos').find((r) => r.id === R2)!
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ index_files_behind: 0 })
    expect(big()).toMatchObject({ index_files_behind: 5, index_continue: true, index_coverage_state: 'filling' })
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(big()).toMatchObject({ index_files_behind: 0, index_continue: false })
  })

  it('few GitHub calls left: nothing is read, and the repo waits its turn without an error', async () => {
    callsLeft = 1999
    const res = await sweep()
    expect(res.body.results[0]).toMatchObject({ ok: false, error: 'github_calls_low' })
    expect(fetched).toEqual([])
    expect(repo1()).toMatchObject({ index_continue: true, last_index_error: null })
  })

  it('files over the plan stay out and do not count as left over', async () => {
    plan.cap = 2
    await sweep()
    expect(livePaths()).toHaveLength(2)
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 0, index_continue: false, index_coverage_state: 'capped' })
  })

  it('a full index takes new code in and lets a test go; with a second repo nothing is swapped', async () => {
    plan.cap = 3
    const files = github['acme/app']!.files = { 'src/a.ts': code('a'), 'src/a.test.ts': code('aTest'), 'src/b.test.ts': code('bTest') } as Record<string, string>
    await sweep()
    files['src/new.ts'] = code('fresh')
    db.table('project_repos').push(repoRow({ id: R2, repo_url: 'https://github.com/acme/api', is_primary: false }))
    github['acme/api'] = { files: {}, branch: 'main', head: 'h' }
    await sweep()
    expect(livePaths()).toEqual(['src/a.test.ts', 'src/a.ts', 'src/b.test.ts'])
    db.table('project_repos').pop()
    await sweep()
    expect(livePaths()).toEqual(['src/a.ts', 'src/b.test.ts', 'src/new.ts'])
    expect(repo1()).toMatchObject({ index_files_behind: 0, index_continue: false, index_coverage_state: 'capped' })
    fetched = []
    await sweep()
    expect(fetched).toEqual([])
    expect(livePaths()).toEqual(['src/a.ts', 'src/b.test.ts', 'src/new.ts'])
  })

  it('a large swap takes several sweeps, each asks for the next, and no test comes back', async () => {
    plan.cap = 150
    const files = github['acme/app']!.files = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`src/t${i}.test.ts`, code(`t${i}`)]))
    await sweep()
    expect(livePaths()).toHaveLength(150)
    Object.assign(files, many(130))
    await sweep()
    const tests = () => livePaths().filter((p) => p.endsWith('.test.ts'))
    const first = tests()
    expect([first.length, livePaths().length]).toEqual([50, 150])
    expect(repo1()).toMatchObject({ index_files_behind: 30, index_continue: true })
    await sweep()
    const second = tests()
    expect([second.length, livePaths().length]).toEqual([20, 150])
    expect(second.every((p) => first.includes(p))).toBe(true)
    expect(repo1()).toMatchObject({ index_files_behind: 0, index_continue: false })
    await sweep()
    expect(tests()).toEqual(second)
  })

  it('a push of new code to a full index asks the next sweep to make room', async () => {
    plan.cap = 2
    const files = github['acme/app']!.files = { 'src/a.ts': code('a'), 'src/a.test.ts': code('aTest') } as Record<string, string>
    await sweep()
    files['src/new.ts'] = code('fresh')
    github['acme/app']!.head = 'head-2'
    await push({ added: ['src/new.ts'] })
    expect(livePaths()).toEqual(['src/a.test.ts', 'src/a.ts'])
    expect(repo1()).toMatchObject({ index_files_behind: 1, index_continue: true })
    await sweep()
    expect(livePaths()).toEqual(['src/a.ts', 'src/new.ts'])
    expect(repo1()).toMatchObject({ index_files_behind: 0, index_continue: false, commit_sha: 'head-2' })
  })

  it('new code whose first read failed still gets the place that was made for it', async () => {
    plan.cap = 2
    const files = github['acme/app']!.files = { 'src/a.ts': code('a'), 'src/a.test.ts': code('aTest') } as Record<string, string>
    await sweep()
    files['src/new.ts'] = code('fresh')
    h.state.failEmbed = true
    await sweep()
    h.state.failEmbed = false
    await sweep()
    await sweep()
    expect(livePaths()).toEqual(['src/a.ts', 'src/new.ts'])
  })

  it('a failed embedder keeps the commit where it is', async () => {
    await sweep()
    github['acme/app']!.head = 'head-2'
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    h.state.failEmbed = true
    await sweep()
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 1, index_continue: false })
    expect(repo1().last_index_error).toContain('embedder down')
  })
})

describe('the code map after a repair', () => {
  it('is rebuilt once, also when the last run only compared', async () => {
    h.state.env.MUSHI_REPO_INDEX_SWEEP_RUN_FILES = '30'
    github['acme/app']!.files = many(50)
    await sweep()
    await sweep()
    expect(db.table('codebase_analyze_jobs')).toHaveLength(1)
    // As before the versions were recorded: one file left the repo, nothing else changed.
    db.table(FILES).length = 0
    repo1().index_files_behind = null
    delete github['acme/app']!.files['src/f7.ts']
    await sweep()
    expect(repo1().index_files_behind).toBe(19)
    expect(db.table('codebase_analyze_jobs')).toHaveLength(1)
    await sweep()
    expect(repo1().index_files_behind).toBe(0)
    expect(db.table('codebase_analyze_jobs')).toHaveLength(2)
    await sweep()
    expect(db.table('codebase_analyze_jobs')).toHaveLength(2)
  })
})

describe('files that left the repo', () => {
  it('a listed file that GitHub does not give keeps its parts', async () => {
    await sweep()
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    refuse = 'src/f1.ts'
    await sweep()
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts'])
    expect(repo1()).toMatchObject({ index_files_behind: 1, commit_sha: 'head-1' })
    refuse = null
    await sweep()
    expect(repo1().index_files_behind).toBe(0)
  })

  it('leave the index, and come back without a new embedding', async () => {
    await sweep()
    const { ['src/f1.ts']: gone, ...rest } = github['acme/app']!.files
    github['acme/app']!.files = rest
    await sweep()
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f2.ts'])
    h.state.embedded = []
    github['acme/app']!.files = { ...rest, 'src/f1.ts': gone! }
    await sweep()
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts'])
    expect(h.state.embedded).toEqual([])
  })

  it.each([
    ['a tree that GitHub cut short', () => { github['acme/app']!.truncated = true }],
    ['a branch that is not the default one', () => { github['acme/app']!.branch = 'develop' }],
    ['another repo of the app that cannot be read', () => {
      db.table('project_repos').push(repoRow({ id: R2, repo_url: 'https://github.com/acme/api', indexing_enabled: false }))
      github['acme/api'] = { files: many(2, 'api'), branch: 'main', head: 'x', treeStatus: 502 }
    }],
  ])('nothing is marked after %s', async (_name, change) => {
    await sweep()
    delete github['acme/app']!.files['src/f1.ts']
    change()
    await sweep()
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts'])
  })

  it('a file that only the app\'s other repo has stays', async () => {
    await sweep()
    db.table('project_repos').push(repoRow({ id: R2, repo_url: 'https://github.com/acme/api', indexing_enabled: false }))
    github['acme/api'] = { files: { 'src/f1.ts': code('other') }, branch: 'main', head: 'x' }
    github['acme/app']!.files = { 'src/f0.ts': code('src0') }
    await sweep()
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts'])
  })

  it('too many at once: none leave, and the number is kept for the console', async () => {
    github['acme/app']!.files = many(120)
    await sweep()
    github['acme/app']!.files = many(20)
    await sweep()
    expect(livePaths()).toHaveLength(120)
    expect(repo1().index_gone_held).toEqual({ files: 100, of: 120 })
    github['acme/app']!.files = many(120)
    await sweep()
    expect(repo1().index_gone_held).toBeNull()
  })

  it('a path filter that leaves out most of the index is held the same way', async () => {
    github['acme/app']!.files = { ...many(100), ...many(20, 'lib') }
    await sweep()
    repo1().path_globs = ['lib/**']
    await sweep()
    expect(livePaths()).toHaveLength(120)
    expect(repo1().index_gone_held).toEqual({ files: 100, of: 120 })
  })
})

describe('a push', () => {
  beforeEach(async () => {
    await sweep()
    fetched = []
    github['acme/app']!.head = 'head-2'
  })

  it('reads the changed files and moves the commit when nothing else differs', async () => {
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    const res = await push({ modified: ['src/f1.ts'] })
    expect(res).toMatchObject({ status: 200, body: { ok: true, behind: 0 } })
    expect(fetched).toEqual(['src/f1.ts'])
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_continue: false })
  })

  it('too large for one run: reads 100 files, and the sweep does the rest', async () => {
    const files = many(250, 'lib')
    Object.assign(github['acme/app']!.files, files)
    const res = await push({ added: Object.keys(files) })
    expect(res).toMatchObject({ status: 200, body: { behind: 150 } })
    expect(fetched).toHaveLength(100)
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 150, index_continue: true })
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_files_behind: 0, index_continue: false })
  })

  // A release merged as one commit: 385 files, some of them large. The run before this change was stopped
  // by the computing-time limit there and nothing asked for the rest before the daily sweep.
  it('a merge of 385 files: no run does more than its share, and the sweeps finish it', async () => {
    const files = Object.fromEntries(Array.from({ length: 385 }, (_, i) => [`lib/f${i}.ts`, Array.from({ length: i % 5 === 0 ? 20 : 3 }, (_, k) => code(`lib${i}_${k}`)).join('\n')]))
    Object.assign(github['acme/app']!.files, files)
    const runs: number[] = []
    const embeddedBy = async (run: () => Promise<unknown>) => {
      const before = h.state.embedded.length
      await run()
      runs.push(h.state.embedded.length - before)
    }
    await embeddedBy(() => push({ added: Object.keys(files) }))
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_continue: true })
    for (let i = 0; i < 20 && repo1().index_continue; i++) await embeddedBy(() => call({ mode: 'sweep', only: 'unfinished' }))
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_files_behind: 0, index_continue: false })
    expect(livePaths()).toHaveLength(388)
    // 225 new parts (each counts twice in a run's 450), and at most the group of 25 files under way by then.
    expect(Math.max(...runs)).toBeLessThanOrEqual(225 + 25 * 20)
  })

  it('asks for the next sweep before it reads: a push that is stopped halfway is not lost', async () => {
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    const real = globalThis.fetch
    let asked: unknown
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      // The platform stops the worker here: only what is stored by now counts.
      if (String(input instanceof Request ? input.url : input).includes('/git/trees/')) asked = repo1().index_continue
      return real(input, init)
    }))
    await push({ modified: ['src/f1.ts'] })
    expect(asked).toBe(true)
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_continue: false })
  })

  it('counts the file lists it read: in a very large repo it reads fewer files', async () => {
    // Four new parts a file, each counted twice: 75 files use up a run's 450. The list of 40,000 files takes 200 of them.
    const lib = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`lib/f${i}.ts`, [0, 1, 2, 3].map((k) => code(`lib${i}_${k}`)).join('\n')]))
    Object.assign(github['acme/app']!.files, Object.fromEntries(Array.from({ length: 40_000 }, (_, i) => [`big/f${i}.ts`, ''])), lib)
    await push({ added: Object.keys(lib) })
    expect(fetched).toHaveLength(50)
    expect(repo1().index_continue).toBe(true)
  })

  it('a missed earlier push keeps the commit back until the sweep has read it', async () => {
    github['acme/app']!.files['src/f0.ts'] = code('missed')
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    await push({ modified: ['src/f1.ts'] })
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_files_behind: 1, index_continue: true })
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_files_behind: 0 })
  })

  it('a removed file leaves; one that is still in the commit stays', async () => {
    delete github['acme/app']!.files['src/f1.ts']
    await push({ removed: ['src/f1.ts', 'src/f2.ts'] })
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f2.ts'])
    expect(repo1().commit_sha).toBe('head-2')
  })

  it.each([
    ['without the file list', () => { github['acme/app']!.treeStatus = 502 }],
    ['with a file list that was cut short', () => { github['acme/app']!.truncated = true }],
    ['when the app has a second repo', () => { db.table('project_repos').push(repoRow({ id: R2, repo_url: 'https://github.com/acme/api', indexing_enabled: false })) }],
  ])('%s, removed files are left to the sweep', async (_name, change) => {
    delete github['acme/app']!.files['src/f1.ts']
    change()
    expect((await push({ removed: ['src/f1.ts'] })).status).toBe(200)
    expect(livePaths()).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts'])
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_continue: true })
  })

  it('a push that removes most of the repo marks nothing', async () => {
    github['acme/app']!.files = many(120)
    await sweep()
    github['acme/app']!.files = many(20)
    github['acme/app']!.head = 'head-3'
    await push({ removed: Object.keys(many(120)).slice(20) })
    expect(livePaths()).toHaveLength(120)
    expect(repo1()).toMatchObject({ commit_sha: 'head-2', index_continue: true })
    await call({ mode: 'sweep', only: 'unfinished' })
    expect(repo1()).toMatchObject({ index_gone_held: { files: 100, of: 120 }, index_continue: false })
  })

  it.each([
    ['GitHub does not give the file list', () => { github['acme/app']!.treeStatus = 502 }],
    ['few GitHub calls are left', () => { callsLeft = 1500 }],
  ])('%s: the sweep takes it over', async (_name, change) => {
    github['acme/app']!.files['src/f1.ts'] = code('changed')
    change()
    const res = await push({ modified: ['src/f1.ts'] })
    expect(res.status).toBe(200)
    expect(fetched).toEqual([])
    expect(repo1()).toMatchObject({ commit_sha: 'head-1', index_continue: true })
  })
})
