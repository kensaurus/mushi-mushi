/**
 * Code uploaded with `mushi index`, in an app without a connected repo: diagnoses, the map, Search, Ask,
 * Tour, Domains and file explanations read it, unless a person switched the indexing of its repo off, which
 * counts for a connected app the same way, and per repo when there are several. What
 * apps/docs/content/admin/explore.mdx says about an upload rests on this.
 * The rows are what the upload stores: parts made by its own chunker, and nothing that was built later.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { chunk } from '../../supabase/functions/_shared/code-indexer.ts'

const id = (n: number) => `${n.toString(16)}000000b-0000-4000-8000-000000000000`
const [APP, TEAM, OWNER] = [1, 2, 3].map(id) as [string, string, string]
const FILES: Record<string, string> = {
  // Every line belongs to a function: the chunker makes parts, and no part for the whole file.
  'src/cart.ts': "import { RATES } from './rates'\n\nexport function addToCart(item: string) {\n  return [item, RATES.standard]\n}\n\nexport function emptyCart() {\n  return [] as string[]\n}\n",
  // No function: one part for the whole file.
  'src/rates.ts': 'export const RATES = { standard: 0.1, reduced: 0.08 }\n',
  'api/orders.py': 'def list_orders(db):\n    return db.query("orders").all()\n',
}

let db: FakeDb
let row = 0
const NO_KEY = 'OPENAI_API_KEY not set (and no BYOK key configured)'
const embedded = vi.fn(async (): Promise<number[]> => { throw new Error(NO_KEY) })
vi.mock('../../supabase/functions/_shared/embeddings.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), createEmbedding: (...a: unknown[]) => embedded(...(a as [])), createEmbeddingBatch: (texts: string[]) => Promise.all(texts.map(() => embedded())) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set('userId', OWNER); c.set('projectId', APP); c.set('authMethod', 'jwt'); await next() }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const ENV: Record<string, string> = { SUPABASE_URL: 'http://fake.local', SUPABASE_SERVICE_ROLE_KEY: 'made-up' }
let app: Hono
beforeAll(async () => {
  Object.assign(globalThis, { Deno: { env: { get: (k: string) => ENV[k] } }, EdgeRuntime: { waitUntil: () => {} } })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  app = new Hono()
  const routes = '../../supabase/functions/api/routes'
  ;(await import(`${routes}/project-codebase.ts`)).registerProjectCodebaseRoutes(app)
  ;(await import(`${routes}/codebase-understand.ts`)).registerCodebaseUnderstandRoutes(app)
  ;(await import(`${routes}/sync.ts`)).registerSyncRoutes(app)
}, 120_000)
afterAll(() => vi.unstubAllGlobals())

function seed(settings: Record<string, unknown> = {}, files = FILES) {
  const team = { id: TEAM, name: 'Team', slug: 'team', is_personal: false }
  db = makeFakeDb({
    projects: [{ id: APP, name: 'Shop', slug: 'shop', organization_id: TEAM, owner_id: OWNER, created_at: '2026-12-10T00:00:00Z' }],
    organizations: [team],
    organization_members: [{ organization_id: TEAM, user_id: OWNER, role: 'owner', organizations: team }],
    project_settings: [{ project_id: APP, codebase_index_enabled: false, ...settings }],
    project_repos: [],
    project_codebase_graph: [],
    project_codebase_files: Object.entries(files).flatMap(([file_path, source]) => chunk(file_path, source).map((part) => ({
      id: `r${String(++row).padStart(6, '0')}`, project_id: APP, file_path, symbol_name: part.symbolName, signature: part.signature, line_start: part.lineStart, line_end: part.lineEnd,
      language: part.language, content_preview: part.body, imports: file_path === 'src/cart.ts' ? ['./rates'] : [], embedding_768: [0.1, 0.2],
      last_modified: '2026-12-10T00:00:00Z', tombstoned_at: null,
    }))),
  }, { autoId: true, maxRows: 1000 })
}
beforeEach(() => { embedded.mockClear(); seed() })

const ask = async (path: string, body?: unknown) => {
  const res = await app.request(path.startsWith('/v1') ? path : `/v1/admin/projects/${APP}/codebase/${path}`, {
    headers: { 'X-Mushi-Project-Id': APP, 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, ...((await res.json()) as { data?: any; error?: { code: string; message?: string } }) }
}

/** Reads of `table` fail; `column`, `start`: only those that select it, or whose selection starts like this. */
function failTable(table: string, column = '', start = '') {
  const from = db.from.bind(db)
  db.from = ((t: string) => {
    const q = from(t)
    if (t !== table) return q
    const select = q.select.bind(q) as (...a: unknown[]) => unknown
    q.select = ((cols: string, opts?: unknown) => {
      if (!String(cols).includes(column) || !String(cols).startsWith(start)) return select(cols, opts)
      const failed: unknown = new Proxy(() => {}, {
        get: (_t, key) => (key === 'then' ? (done: (v: unknown) => void) => done({ data: null, count: null, error: { message: 'connection refused' } }) : () => failed),
      })
      return failed
    }) as never
    return q
  }) as never
}

it('the chunker leaves a file full of functions without a part for the whole file', () => {
  const whole = db.tables.project_codebase_files!.filter((r) => r.symbol_name === null).map((r) => r.file_path)
  expect(whole).toEqual(['src/rates.ts'])
})

describe('uploaded files, no connected repo', () => {
  it('layers and graph: every uploaded file, with its imports', async () => {
    const { status, data } = await ask('explore')
    expect(status).toBe(200)
    expect(data.nodes.map((n: { metadata: { file_path: string } }) => n.metadata.file_path).sort()).toEqual(Object.keys(FILES).sort())
    expect(data.edges.map((e: { source_node_id: string; target_node_id: string }) => [e.source_node_id, e.target_node_id])).toEqual([['src/cart.ts', 'src/rates.ts']])
    expect(data.total_files).toBe(3)
  })
  it('heat: the same files', async () => {
    const { status, data } = await ask('heat')
    expect(status).toBe(200)
    expect(data.paths.sort()).toEqual(Object.keys(FILES).sort())
  })
  it('more parts than one answer of the database holds', async () => {
    const many = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`src/m${i}.ts`, `export function a${i}() {\n  return ${i} + ${i}\n}\n\nexport function b${i}() {\n  return ${i} * ${i}\n}\n`]))
    seed({}, many)
    expect(db.tables.project_codebase_files).toHaveLength(1400)
    const { data } = await ask('explore')
    expect([data.nodes.length, data.total_files]).toEqual([700, 700])
    expect((await ask('/v1/admin/explore/stats')).data.indexedFiles).toBe(700)
  })
  it('the page hears that the uploaded files are read', async () => {
    const { data } = await ask('/v1/admin/explore/stats')
    expect(data).toMatchObject({ codebaseIndexEnabled: false, indexedFiles: 3, codeIndexUse: 'upload', topPriority: 'ready', layers: { backend: 1, other: 2 } })
    expect(data.topPriorityLabel).toBe('3 files sent with mushi index. This page and the diagnoses read them.')
    expect(data.topPriorityTo).toBe(`/explore?tab=ask&project=${APP}`)
  })
  it('search by name answers without a key', async () => {
    const { status, data } = await ask('search', { query: 'orders', mode: 'name' })
    expect(status).toBe(200)
    expect(data.results.map((r: { file_path: string }) => r.file_path)).toContain('api/orders.py')
    expect(embedded).not.toHaveBeenCalled()
  })
  it('search by meaning needs a key', async () => {
    const roles = db.rpc.bind(db)
    db.rpc = ((fn: string, args?: Record<string, unknown>) => (fn === 'match_codebase_files' ? Promise.resolve({ data: [{ id: 'x', file_path: 'src/rates.ts', symbol_name: null, similarity: 0.8 }], error: null }) : roles(fn, args))) as never
    const query = { query: 'where is the tax set' }
    expect((await app.request(`/v1/admin/projects/${APP}/codebase/search`, { method: 'POST', body: JSON.stringify(query) })).status).toBe(500)
    embedded.mockResolvedValueOnce([0.1, 0.2])
    const { status, data } = await ask('search', query)
    expect([status, data.results.map((r: { file_path: string }) => r.file_path)]).toEqual([200, ['src/rates.ts']])
  })
  it('the upload needs one too: without it nothing is stored', async () => {
    const before = db.tables.project_codebase_files!.length
    const { data } = await ask('/v1/sync/codebase/upload', { filePath: 'src/new.ts', source: FILES['src/cart.ts'] })
    expect(data.chunks).toBe(0)
    expect(data.chunk_errors.join()).toContain(NO_KEY)
    expect(db.tables.project_codebase_files).toHaveLength(before)
  })
  const ANSWERS: Array<[string, string, unknown]> = [
    ['Ask', 'chat', { messages: [{ role: 'user', content: 'Where are the rates?' }] }],
    ['Ask, live', 'chat/stream', { messages: [{ role: 'user', content: 'Where are the rates?' }] }],
    ['Domains', 'domains', undefined],
    ['a file explanation', 'summary?file_path=src/rates.ts', undefined],
    ['the explanation of a file that is stored in parts', 'summary?file_path=src/cart.ts', undefined],
  ]
  it.each(ANSWERS)('%s gets past the index: only an AI key is missing here', async (_name, path, body) => {
    const { status, error } = await ask(path, body)
    expect([status, error?.code]).toEqual([503, 'NO_LLM_KEY'])
  })
  it('Tour lists its stops without a key', async () => {
    const { status, data } = await ask('tour')
    expect(status).toBe(200)
    expect(data.stops.flatMap((s: { file_paths: string[] }) => s.file_paths).sort()).toEqual(Object.keys(FILES).sort())
  })
  it.each([...ANSWERS, ['Tour', 'tour', undefined] as [string, string, unknown]])('%s says that the index is off, once a person switched the repo off', async (_name, path, body) => {
    db.tables.project_repos!.push(SWITCHED_OFF)
    const { status, error } = await ask(path, body)
    expect([status, error?.code]).toEqual([400, 'INDEX_DISABLED'])
    expect(error?.message).toContain('switched off')
    // The same for a connected app, whose setting stays on.
    db.tables.project_settings![0]!.codebase_index_enabled = true
    expect((await ask(path, body)).error?.code).toBe('INDEX_DISABLED')
  })
  it.each([...ANSWERS, ['Tour', 'tour', undefined] as [string, string, unknown]])('%s: a switch that cannot be read is not "off"', async (_name, path, body) => {
    db.tables.project_settings![0]!.codebase_index_enabled = true
    failTable('project_repos')
    const { status, error } = await ask(path, body)
    expect([status, error?.code]).toEqual([503, 'INDEX_NOT_CHECKED'])
  })
  it.each(['tour', 'domains', 'impact?paths=src/rates.ts'])('%s: files that cannot be read are an answer, not a crash', async (path) => {
    failTable('project_codebase_files', 'file_path')
    const { status, error } = await ask(path)
    expect([status, error?.code]).toEqual([503, 'INDEX_NOT_CHECKED'])
  })
  it('impact works on the stored files, for pasted paths', async () => {
    const { status, data } = await ask('impact?paths=src/rates.ts')
    expect([status, data.affected_file_paths]).toEqual([200, expect.arrayContaining(['src/cart.ts'])])
  })
  it('Analyze says that it needs a repo', async () => {
    const { status, error } = await ask('analyze', {})
    expect([status, error?.code]).toEqual([400, 'INDEX_DISABLED'])
    expect(error?.message).toContain('connected GitHub repo')
  })
  it('the page of a connected app says it when the repo is switched off, or when that was not read', async () => {
    db.tables.project_settings![0]!.codebase_index_enabled = true
    db.tables.project_repos!.push({ ...SWITCHED_OFF })
    expect((await ask('/v1/admin/explore/stats')).data).toMatchObject({ codeIndexUse: 'off', topPriority: 'partial', topPriorityLabel: expect.stringContaining('Code indexing is off') })
    failTable('project_repos', 'indexing_enabled', 'id, repo_url')
    expect((await ask('/v1/admin/explore/stats')).data).toMatchObject({ codeIndexUse: 'unknown', topPriorityLabel: expect.stringContaining('could not check') })
  })
  it('an app without any code says it too', async () => {
    seed({}, {})
    expect((await ask('tour')).error?.code).toBe('INDEX_DISABLED')
  })
  it('the graph of Tour and Domains has the files that are stored in parts', async () => {
    const { loadExploreGraph } = await import('../../supabase/functions/_shared/codebase-understand.ts')
    const { nodes, edges } = await loadExploreGraph(db as never, APP)
    expect(nodes.map((n) => n.id).sort()).toEqual(Object.keys(FILES).sort())
    expect(edges.map((e) => [e.source_node_id, e.target_node_id])).toEqual([['src/cart.ts', 'src/rates.ts']])
  })
})

/** A repo a person connected, with its indexing switched off on the Repo page or through the API. */
const SWITCHED_OFF = { id: 'r-off', project_id: APP, repo_url: 'https://github.com/o/shop', is_primary: true, indexing_enabled: false }

describe('a diagnosis', () => {
  const found = [{ id: 'x', file_path: 'src/cart.ts', symbol_name: 'addToCart', content_preview: 'x', similarity: 0.8 }]
  const diagnose = async () => {
    const { getRelevantCodeWithReason } = await import('../../supabase/functions/_shared/rag.ts')
    db.rpc = ((fn: string) => Promise.resolve({ data: fn === 'match_codebase_files' ? found : null, error: null })) as never
    return getRelevantCodeWithReason(db as never, APP, { symptom: 'The cart stays empty' })
  }
  const upload = async () => {
    db.rpc = ((fn: string, args: { p_rows?: Array<Record<string, unknown>> }) => {
      if (fn === 'upsert_codebase_chunks') for (const r of args.p_rows ?? []) db.tables.project_codebase_files!.push({ id: `u${++row}`, tombstoned_at: null, ...r })
      return Promise.resolve({ data: (args.p_rows ?? []).length, error: null })
    }) as never
    embedded.mockResolvedValue([0.1, 0.2])
    return (await ask('/v1/sync/codebase/upload', { filePath: 'src/cart.ts', source: FILES['src/cart.ts'] })).data
  }
  beforeEach(() => seed({}, {}))
  afterEach(() => { embedded.mockReset(); embedded.mockImplementation(async () => { throw new Error(NO_KEY) }) })

  it('has no code before the first upload, and pays for no embedding', async () => {
    expect(await diagnose()).toEqual({ files: [], reason: 'disabled' })
    expect(embedded).not.toHaveBeenCalled()
  })
  it('gets the file after `mushi index`, without GitHub; also in an app without a settings row', async () => {
    expect(await upload()).toMatchObject({ chunks: 2, index: 'upload' })
    expect(await diagnose()).toMatchObject({ reason: 'ok', files: [{ filePath: 'src/cart.ts' }] })
    expect(db.tables.project_settings![0]!.codebase_index_enabled).toBe(false)
    db.tables.project_settings!.length = 0
    expect((await diagnose()).reason).toBe('ok')
  })
  it('switched off stays off: the upload says so, changes no switch, and nothing reads the file', async () => {
    db.tables.project_repos!.push({ ...SWITCHED_OFF })
    expect(await upload()).toMatchObject({ chunks: 2, index: 'off' })
    expect(db.tables.project_repos![0]!.indexing_enabled).toBe(false)
    embedded.mockClear()
    expect(await diagnose()).toEqual({ files: [], reason: 'switched_off' })
    expect(embedded).not.toHaveBeenCalled()
  })
  it('a connected app: the switch counts, whatever the setting says', async () => {
    db.tables.project_settings![0]!.codebase_index_enabled = true
    db.tables.project_repos!.push({ ...SWITCHED_OFF })
    expect((await diagnose()).reason).toBe('switched_off')
    expect((await upload()).index).toBe('off')
    db.tables.project_repos![0]!.indexing_enabled = true
    expect((await diagnose()).reason).toBe('ok')
  })
  describe('two repos, one switched off', () => {
    const hit = (file_path: string) => ({ id: file_path, file_path, symbol_name: null, content_preview: 'x', similarity: 0.8 })
    const read = (file_path: string, repo_id: string | null, indexed_at: string | null = '2026-12-24T10:00:00Z') => ({ project_id: APP, repo_id, file_path, indexed_at })
    let asked: Record<string, unknown> = {}
    const search = async (...paths: string[]) => {
      const { getRelevantCodeWithReason } = await import('../../supabase/functions/_shared/rag.ts')
      db.rpc = ((fn: string, args: Record<string, unknown>) => {
        if (fn === 'match_codebase_files') asked = args
        return Promise.resolve({ data: fn === 'match_codebase_files' ? paths.map(hit) : null, error: null })
      }) as never
      const { reason, files } = await getRelevantCodeWithReason(db as never, APP, { symptom: 'The cart stays empty' })
      return [reason, files.map((f) => f.filePath)]
    }
    beforeEach(() => {
      seed({ codebase_index_enabled: true })
      embedded.mockResolvedValue([0.1, 0.2])
      db.tables.project_repos!.push({ ...SWITCHED_OFF }, { ...SWITCHED_OFF, id: 'r-on', repo_url: 'https://github.com/o/api', indexing_enabled: true })
      db.tables.project_codebase_index_files = [
        read('api/orders.py', 'r-on'), read('src/cart.ts', 'r-off'), read('sent.ts', null, null),
        // In both repos: the one read last wrote the text.
        read('both-on.ts', 'r-off'), read('both-on.ts', 'r-on', '2026-12-24T11:00:00Z'),
        read('both-off.ts', 'r-on'), read('both-off.ts', 'r-off', '2026-12-24T11:00:00Z'),
        // Tried, never read.
        read('failed.ts', 'r-on', null),
      ]
    })
    it('leaves out the files of that repo only, and those it cannot place', async () => {
      expect(await search('src/cart.ts', 'api/orders.py', 'sent.ts', 'both-on.ts', 'both-off.ts', 'failed.ts', 'old.ts')).toEqual(['ok', ['api/orders.py', 'sent.ts', 'both-on.ts']])
      // The search cannot leave a repo out, nor give source its places, so it is asked for more than it returns.
      expect(asked.match_count).toBe(50)
      expect(await search('src/cart.ts')).toEqual(['switched_off', []])
      expect(await search()).toEqual(['no_matches', []])
      db.tables.project_repos![0]!.indexing_enabled = true
      expect((await search('src/cart.ts'))[0]).toBe('ok')
    })
    it('reads nothing when the origin of the files cannot be read', async () => {
      failTable('project_codebase_index_files')
      expect(await search('api/orders.py')).toEqual(['not_checked', []])
    })
    it.each(['chat', 'chat/stream'])('Ask (%s) says the same, and asks no AI', async (path) => {
      ENV.ANTHROPIC_API_KEY = 'made-up'
      onTestFinished(() => void delete ENV.ANTHROPIC_API_KEY)
      const rpc = db.rpc.bind(db) as (...a: unknown[]) => unknown
      db.rpc = ((fn: string, ...a: unknown[]) => (fn === 'match_codebase_files' ? Promise.resolve({ data: [hit('api/orders.py')], error: null }) : rpc(fn, ...a))) as never
      failTable('project_codebase_index_files')
      vi.mocked(fetch).mockClear()
      const { status, error } = await ask(path, { messages: [{ role: 'user', content: 'Where are the orders?' }] })
      expect([status, error?.code]).toEqual([503, 'INDEX_NOT_CHECKED'])
      expect(fetch).not.toHaveBeenCalled()
    })
    it('Tour and file explanations leave it out too; a switch asks for a new Tour, and the map keeps showing what is stored', async () => {
      expect((await ask('tour')).data.stops.flatMap((s: { file_paths: string[] }) => s.file_paths)).toEqual(['api/orders.py'])
      expect((await ask('tour')).data.cached).toBe(true)
      expect((await ask('summary?file_path=src/cart.ts')).error).toMatchObject({ code: 'INDEX_DISABLED', message: expect.stringContaining('the repo this file is from') })
      expect((await ask('summary?file_path=api/orders.py')).error?.code).toBe('NO_LLM_KEY')
      expect((await ask('explore')).data.total_files).toBe(3)
      db.tables.project_repos![0]!.indexing_enabled = true
      const again = (await ask('tour')).data
      expect([again.cached, again.stops.length > 1]).toEqual([false, true])
    })
    it('is in mushi doctor by name', async () => {
      const { runDoctorChecks } = await import('../../supabase/functions/api/routes/doctor.ts')
      const { checks } = await runDoctorChecks(db as never, OWNER, { projectIds: [APP], platform: false, instance: false })
      expect(checks.find((c) => c.name.startsWith('codebase_index_off'))).toMatchObject({ status: 'info', summary: expect.stringContaining('switched off for o/shop, so') })
    })
  })
  it('a row that a rename retired is nobody\'s switch', async () => {
    const { loadCodeReading } = await import('../../supabase/functions/_shared/code-index-use.ts')
    const read = (...rows: Array<Record<string, unknown>>) => {
      seed({ codebase_index_enabled: true })
      db.tables.project_repos!.push(...rows.map((r) => ({ ...SWITCHED_OFF, github_repo_id: 101, ...r })))
      return loadCodeReading(db as never, APP)
    }
    const retired = { id: 'r-old', is_primary: false }
    expect(await read(retired, { id: 'r-new', indexing_enabled: true })).toEqual({ use: 'repo', off: [] })
    // The row in use is switched off: that is a person's word. Files stored under either row stay unread, also beside another repo.
    const off = { id: 'r-new', repo_url: 'https://github.com/o/store' }
    expect(await read(retired, off)).toEqual({ use: 'off', off: [{ id: 'r-old', repo_url: SWITCHED_OFF.repo_url }, off] })
    const { keepReadable } = await import('../../supabase/functions/_shared/code-index-use.ts')
    const reading = await read(retired, off, { id: 'r-api', github_repo_id: 202, is_primary: false, indexing_enabled: true })
    db.tables.project_codebase_index_files = [['old.ts', 'r-old'], ['api.ts', 'r-api']].map(([file_path, repo_id]) => ({ project_id: APP, file_path, repo_id, indexed_at: '2026-12-24T10:00:00Z' }))
    expect(await keepReadable(db as never, APP, reading, ['old.ts', 'api.ts'], (p) => p)).toEqual(['api.ts'])
    // Another repo, or one whose number is not known, is switched off like any other.
    for (const github_repo_id of [202, null]) expect((await read({ ...retired, github_repo_id }, { id: 'r-new', indexing_enabled: true })).off).toHaveLength(1)
    // Both off and neither the main one: none of them is taken for the other's leftover.
    expect((await read(retired, { id: 'r-b', is_primary: false })).use).toBe('off')
  })
  it('reads the files of a repo that was added by hand', async () => {
    db.tables.project_repos!.push({ ...SWITCHED_OFF, indexing_enabled: true })
    expect((await upload()).index).toBe('repo')
    expect((await diagnose()).reason).toBe('ok')
  })
  it('an unread database is a fault, not an index that is off', async () => {
    const from = db.from.bind(db)
    db.from = ((t: string) => (t === 'project_settings' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) } : from(t))) as never
    expect((await diagnose()).reason).toBe('not_checked')
    seed({ codebase_index_enabled: true })
    failTable('project_repos')
    expect((await diagnose()).reason).toBe('not_checked')
    expect(embedded).not.toHaveBeenCalled()
  })
})

describe('the setup checks', () => {
  it('mushi doctor passes the code index of an app with uploaded files, and says nothing for one without code', async () => {
    const { runDoctorChecks } = await import('../../supabase/functions/api/routes/doctor.ts')
    const line = async () => (await runDoctorChecks(db as never, OWNER, { projectIds: [APP], platform: false, instance: false })).checks.filter((c) => c.name.startsWith('codebase_index'))
    expect(await line()).toMatchObject([{ status: 'pass', appName: 'Shop', summary: expect.stringContaining('mushi index') }])
    db.tables.project_repos!.push({ ...SWITCHED_OFF })
    expect(await line()).toMatchObject([{ status: 'info', name: `codebase_index_off:${APP}`, summary: 'Code indexing is switched off for o/shop, so diagnoses do not read its code.' }])
    db.tables.project_repos![0]!.indexing_enabled = true
    expect(await line()).toMatchObject([{ name: `codebase_index:${APP}` }])
    failTable('project_repos', 'indexing_enabled')
    expect(await line()).toMatchObject([{ status: 'warn', summary: expect.stringContaining('Could not read') }])
    seed({}, {})
    expect(await line()).toEqual([])
  })
  it('count uploaded code as indexed', async () => {
    const { loadDispatchReadiness } = await import('../../supabase/functions/api/routes/project-integrations.ts')
    expect((await loadDispatchReadiness(db as never, APP)).hasCodebase).toBe(true)
    db.tables.project_repos!.push({ ...SWITCHED_OFF })
    expect(await loadDispatchReadiness(db as never, APP)).toMatchObject({ hasCodebase: false, codeIndexUse: 'off' })
  })
})
