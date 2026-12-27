/**
 * FILE: packages/server/src/__tests__/recipe-page-reads.test.ts
 * PURPOSE: The Apps page reads every app's recipe rows in a few shared requests
 *          (api/routes/recipe-page-reads.ts). A recipe composed from them is the
 *          recipe composed alone, a busy app or gate never hides another's newest
 *          row, and a batch that fails is read again per app, never shown as empty.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { countReads } from './__stubs__/counting-db.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { refuseCombinedRuns } from './__stubs__/refuse-combined-runs.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let compose: typeof import('../../supabase/functions/api/routes/recipe-compose.ts')
let pageReads: typeof import('../../supabase/functions/api/routes/recipe-page-reads.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  compose = await import('../../supabase/functions/api/routes/recipe-compose.ts')
  pageReads = await import('../../supabase/functions/api/routes/recipe-page-reads.ts')
})

const NOW = new Date('2026-12-03T04:00:00Z')
const pid = (n: number) => `4000000${n}-0000-4000-8000-000000000000`
const IDS = [1, 2, 3].map(pid)
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString()

type Options = Parameters<typeof makeFakeDb>[1]

/** Three apps: one busy, one with a little of everything, one with nothing. */
function seed(options: Options = {}, extra: Record<string, unknown[]> = {}) {
  const run = (id: string, app: number, gate: string, hoursAgo: number, over: Record<string, unknown> = {}) =>
    ({ id, project_id: pid(app), gate, status: 'fail', started_at: at(hoursAgo), completed_at: at(hoursAgo), summary: {}, findings_count: 1, commit_sha: 'c1', ...over })
  const finding = (id: string, runId: string, app: number, severity: string, allowlisted = false) =>
    ({ id, gate_run_id: runId, project_id: pid(app), severity, allowlisted, rule_id: 'r', message: 'm' })
  return makeFakeDb({
    projects: IDS.map((id, i) => ({ id, slug: `app-${i + 1}`, organization_id: null })),
    project_settings: [
      { project_id: pid(1), sentry_dsn: 'https://x@sentry.io/1', supabase_project_ref: 'ref-1' },
      { project_id: pid(2), sentry_dsn: null, supabase_project_ref: 'ref-2' },
    ],
    gate_runs: [
      // App 1 ran one check 400 times since app 2 last ran it.
      ...Array.from({ length: 400 }, (_, i) => run(`busy-${i}`, 1, 'code_health', 1 + i / 100)),
      run('quiet', 2, 'code_health', 900),
      run('still-running', 2, 'code_health', 0.1, { status: 'running', completed_at: null }),
      run('queued', 2, 'code_health', 0.2, { status: 'queued', completed_at: null }),
      run('schema-1', 1, 'schema_drift', 5, { status: 'pass' }),
      run('schema-2', 2, 'schema_drift', 6),
      run('scan-2', 2, 'design_drift', 30, { summary: { phase: 'scan', score: 71 } }),
      run('refresh-2', 2, 'design_drift', 2, { status: 'error', summary: { phase: 'refresh', error: 'no tokens' } }),
      run('upkeep-1', 1, 'upkeep', 1),
    ],
    gate_findings: [
      finding('f1', 'busy-0', 1, 'warn'),
      finding('f2', 'busy-0', 1, 'info'),
      finding('f3', 'schema-2', 2, 'error'),
      finding('f4', 'schema-2', 2, 'error', true),
      finding('f5', 'scan-2', 2, 'warn'),
    ],
    backend_schema_snapshots: [{ project_id: pid(1), captured_at: at(9), schema_hash: 'old' }, { project_id: pid(1), captured_at: at(3), schema_hash: 'new' }],
    connector_snapshots: [
      { project_id: pid(1), kind: 'supabase', is_current: true, ok: true, observed_at: at(4) },
      { project_id: pid(2), kind: 'supabase', is_current: true, ok: true, observed_at: at(4) },
    ],
    inventories: [{ project_id: pid(1), is_current: true, commit_sha: 'c1', validation_errors: [], ingested_at: at(7) }, { project_id: pid(1), is_current: false, commit_sha: 'c0', validation_errors: [], ingested_at: at(1) }],
    graph_nodes: [{ id: 'n1', project_id: pid(1) }],
    metric_series: Array.from({ length: 230 }, (_, i) => ({ project_id: pid(1), metric_name: i % 2 ? 'sentry.errors' : 'web.lcp', dimension: null, value: i, ts: at(i) })),
    releases: [{ project_id: pid(2), version: '1.2.0', status: 'published', published_at: at(20), created_at: at(21) }],
    reports: [{ id: 'b1', project_id: pid(2), environment: { appVersion: '1.2.0' }, created_at: at(10) }, { id: 'b2', project_id: pid(2), environment: { appVersion: '0.9.0' }, created_at: at(24 * 40) }],
    integration_health_history: [{ project_id: pid(1), kind: 'sentry', status: 'ok', checked_at: at(2) }, { project_id: pid(1), kind: 'sentry', status: 'error', checked_at: at(3) }],
    ...extra,
  } as never, options)
}

const deps = () => ({
  resolveRepo: vi.fn(async () => ({ ok: false as const, repoConnected: false, tokenAvailable: false, reason: 'no repo' })),
  getDefaultHead: vi.fn(),
  fetchWorkflowRun: vi.fn(),
  listActionsNames: vi.fn(),
  requiredEnvNames: () => ['NEXT_PUBLIC_MUSHI_PROJECT_ID'],
  now: () => NOW,
}) as never

type Db = ReturnType<typeof seed>
const alone = (db: Db) => Promise.all(IDS.map((id) => compose.composeRecipe(db as never, deps(), id)))
/** The page's way: `batchDb` answers the shared reads, `db` what an app still reads itself. */
async function together(db: Db, batchDb: Db = db) {
  const runs = pageReads.loadLatestRunsByApp(db as never, IDS)
  const openCounts = runs.then((r) => compose.openFindingCounts(db as never, [...r.values()].flat().map((x) => x.id)))
  const page = pageReads.startRecipePageReads(batchDb as never, IDS, NOW, { runs, openCounts })
  return Promise.all(IDS.map((id) => compose.composeRecipe(db as never, deps(), id, { page })))
}

describe('a recipe composed from the page reads', () => {
  it('is the recipe composed alone', async () => {
    const own = await alone(seed())
    expect(await together(seed())).toEqual(own)
    // The seed says something: the apps differ, and the schema drift is counted without the allowlisted one.
    expect(own[0]!.response.elements).not.toEqual(own[2]!.response.elements)
    expect(JSON.stringify(own[1])).toContain('schema-2')
  })

  it.each(['metric_series', 'project_settings'])('is the same when the batch with %s fails: each app reads its own', async (table) => {
    const broken = seed({ failRead: (t) => (t === table ? 'timeout' : null) })
    expect(await together(seed(), broken)).toEqual(await alone(seed()))
  })

  it('fails when the settings cannot be read at all, as alone: never "not connected"', async () => {
    const broken = () => seed({ failRead: (t) => (t === 'project_settings' ? 'timeout' : null) })
    await expect(alone(broken())).rejects.toThrow(/timeout/)
    await expect(together(broken())).rejects.toThrow(/timeout/)
  })

  it('fails when the runs cannot be read: never "never checked"', async () => {
    const db = seed()
    const page = pageReads.startRecipePageReads(db as never, IDS, NOW, { runs: Promise.reject(new Error('gate_runs: timeout')), openCounts: Promise.reject(new Error('gate_runs: timeout')) })
    await expect(compose.composeRecipe(db as never, deps(), pid(1), { page })).rejects.toThrow('gate_runs: timeout')
  })

  it('two current Supabase connections are no single answer, as for maybeSingle alone', async () => {
    const two = [4, 5].map((h) => ({ project_id: pid(2), kind: 'supabase', is_current: true, ok: true, observed_at: at(h) }))
    const checkedAt = async (rows: unknown[]) => (await together(seed({}, { connector_snapshots: rows })))[1]!.response.elements.schema.lastCheckedAt
    expect(await checkedAt(two.slice(0, 1))).toBe(at(4))
    expect(await checkedAt(two)).toBeNull()
  })

  it('counts the findings itself when the page could not count them all', async () => {
    const db = seed()
    const runs = pageReads.loadLatestRunsByApp(db as never, IDS)
    const page = pageReads.startRecipePageReads(db as never, IDS, NOW, { runs, openCounts: Promise.resolve(null) })
    expect(await compose.composeRecipe(db as never, deps(), pid(2), { page })).toEqual(await compose.composeRecipe(seed() as never, deps(), pid(2)))
  })

  it('costs a few requests per app instead of a chain per gate', async () => {
    const one = countReads(seed())
    await alone(one.db)
    const page = countReads(seed())
    await together(page.db)
    // 3 apps: the page's shared reads, and at most 3 of its own per app (the 330 of a 10-app page were 33 per app).
    expect(one.counter.raw()).toBeGreaterThanOrEqual(25 * IDS.length)
    expect(page.counter.raw()).toBeLessThanOrEqual(6 + 3 * IDS.length)
  })
})

describe('loadLatestRunsByApp', () => {
  it('gives the newest finished run per app and gate, the newest scan for design, and no upkeep', async () => {
    const runs = await pageReads.loadLatestRunsByApp(seed() as never, IDS)
    expect(runs.get(pid(1))!.map((r) => r.id).sort()).toEqual(['busy-0', 'schema-1'])
    expect(runs.get(pid(2))!.map((r) => r.id).sort()).toEqual(['quiet', 'scan-2', 'schema-2'])
    expect(runs.get(pid(3))).toEqual([])
  })

  it('settles two runs of the same moment by id, so the card does not change from read to read', async () => {
    const same = (id: string) => ({ id, project_id: pid(1), gate: 'crawl', status: 'pass', started_at: at(1), summary: {} })
    const runs = await pageReads.loadLatestRunsByApp(seed({}, { gate_runs: [same('b'), same('a')] }) as never, IDS)
    expect(runs.get(pid(1))!.map((r) => r.id)).toEqual(['a'])
  })

  it('throws when the runs cannot be read', async () => {
    await expect(pageReads.loadLatestRunsByApp(seed({ failRead: (t) => (t === 'gate_runs' ? 'timeout' : null) }) as never, IDS)).rejects.toThrow(/timeout/)
  })
})

describe('loadLatestRunsByApp when the API refuses the combined request', () => {
  const REFUSALS = [
    ['a request it cannot take', { status: 400, code: 'PGRST100' }],
    ['a URL that is too long', { status: 414 }],
    ['a relationship it cannot find', { status: 400, code: 'PGRST200' }],
    ['a relationship it cannot choose', { status: 300, code: 'PGRST201' }],
  ] as const

  it.each(REFUSALS)('%s: the same rows, read per app, and one line in the log', async (_, refusal) => {
    const { log } = await import('../../supabase/functions/_shared/logger.ts')
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    try {
      const usual = await pageReads.loadLatestRunsByApp(seed() as never, IDS)
      expect(warn).not.toHaveBeenCalled()
      const { db, refused, asked } = refuseCombinedRuns(seed(), refusal)
      const alone = await pageReads.loadLatestRunsByApp(db as never, IDS)
      expect(refused()).toBe(1)
      expect(asked).toContain('gate_runs')
      expect([...usual.values()].flat()).toHaveLength(5)
      for (const id of IDS) expect(alone.get(id)!.map((r) => [r.id, r.project_id, r.gate, r.status])).toEqual(usual.get(id)!.map((r) => [r.id, r.project_id, r.gate, r.status]))
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it.each([['a timeout', { status: 500, code: '57014' }], ['no connection', { status: 503, code: 'PGRST001' }], ['no answer', { status: 0 }]])('%s is a failure, not a reason to ask again', async (_, failure) => {
    const { db, asked } = refuseCombinedRuns(seed(), failure)
    await expect(pageReads.loadLatestRunsByApp(db as never, IDS)).rejects.toThrow(/refused by the test/)
    expect(asked).toEqual(['projects'])
  })

  it('throws when the reads per app fail too: never "no runs"', async () => {
    const { db } = refuseCombinedRuns(seed({ failRead: (t) => (t === 'gate_runs' ? 'timeout' : null) }), { status: 400 })
    await expect(pageReads.loadLatestRunsByApp(db as never, IDS)).rejects.toThrow(/timeout/)
  })
})

describe('newestPerApp', () => {
  const answering = (answer: (ids: string[]) => unknown) => {
    const selects: string[] = []
    const requests: string[][] = []
    const q: Record<string, unknown> = {}
    for (const m of ['eq', 'gte', 'not', 'order', 'limit']) q[m] = () => q
    q.select = (cols: string) => (selects.push(cols), q)
    q.in = (_: string, ids: string[]) => (requests.push(ids), q)
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: answer(requests.at(-1)!), error: null }).then(ok, no)
    return { db: { from: () => q } as never, selects, requests }
  }

  it('names the relationship of every list: PostgREST refuses `reports` without it', async () => {
    const { db, selects } = answering(() => [])
    pageReads.startRecipePageReads(db, IDS, NOW, { runs: Promise.resolve(new Map()), openCounts: Promise.resolve(null) })
    await pageReads.loadLatestRunsByApp(db, IDS)
    const lists = selects.flatMap((s) => [...s.matchAll(/\w+:(\w+)(!\w+)?\(/g)])
    expect(lists.map((m) => m[1])).toContain('reports')
    for (const [, table, hint] of lists) expect(hint, table).toBe(`!${table}_project_id_fkey`)
  })

  it('throws when the answer lacks a list, instead of reading it as none', async () => {
    const { db } = answering((ids) => ids.map((id) => ({ id })))
    await expect(pageReads.loadLatestRunsByApp(db, IDS)).rejects.toThrow(/no g0 in the answer/)
  })

  it('asks for 50 apps at a time', async () => {
    const { db, requests } = answering(() => [])
    await pageReads.loadLatestRunsByApp(db, Array.from({ length: 120 }, (_, i) => `app-${i}`))
    expect(requests.map((r) => r.length)).toEqual([50, 50, 20])
  })
})
