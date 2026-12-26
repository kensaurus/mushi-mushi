/**
 * One file sent with `mushi index` (_shared/codebase-upload.ts), through both upload routes: unchanged
 * code is not embedded again, what is gone from the file leaves the index, and the plan's file limit
 * holds. apps/docs/content/admin/explore.mdx says all three.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { FILES, PARTS, codeIndexRpc } from './__stubs__/fake-code-index.ts'
import { FakeDb } from './__stubs__/fake-supabase.ts'

const P = 'project-1'
let db: FakeDb
let embedded: string[]
let embedFails = ''
let plan: () => Promise<{ id: string }>
const ENV: Record<string, string> = {}

vi.mock('../../supabase/functions/_shared/embeddings.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createEmbeddingBatch: async (texts: string[]) => {
    if (embedFails) throw new Error(embedFails)
    embedded.push(...texts.map((t) => t.split('\n')[0]!))
    return texts.map(() => [0.1, 0.2])
  },
}))
vi.mock('../../supabase/functions/_shared/quota.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProjectPlan: () => plan(),
}))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set('projectId', P); await next() }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})

let app: Hono
beforeAll(async () => {
  Object.assign(globalThis, { Deno: { env: { get: (k: string) => ENV[k] } }, EdgeRuntime: { waitUntil: () => {} } })
  app = new Hono()
  const routes = '../../supabase/functions/api/routes'
  ;(await import(`${routes}/sync.ts`)).registerSyncRoutes(app)
  ;(await import(`${routes}/codebase.ts`)).registerCodebaseRoutes(app)
}, 120_000)
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  embedded = []
  embedFails = ''
  plan = async () => ({ id: 'hobby' })
  delete ENV.MUSHI_REPO_INDEX_SWEEP_FILE_CAP
  db = new FakeDb({ project_settings: [{ project_id: P, codebase_index_enabled: false }], project_repos: [] }, {
    autoId: true,
    maxRows: 1000,
    uniques: { [FILES]: ['project_id', 'repo_id', 'file_path'] },
    rpc: (fn, args) => codeIndexRpc(db, fn, args),
  })
})

const ADD = 'export function add(a: number, b: number) {\n  return a + b\n}\n'
const SUB = 'export function sub(a: number, b: number) {\n  return a - b\n}\n'

async function send(filePath: string, source: string, more: Record<string, unknown> = {}, route = 'sync') {
  const res = await app.request(`/v1/${route}/codebase/upload`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath, source, ...more }),
  })
  const body = (await res.json()) as Record<string, unknown>
  return (route === 'sync' ? body.data : body) as { chunks: number; index?: string; skipped?: string; limit?: number; chunk_errors?: string[] }
}
const live = (path: string) => db.table(PARTS).filter((r) => r.file_path === path && r.tombstoned_at === null).map((r) => r.symbol_name).sort()
const listed = () => db.table(FILES).map((r) => r.file_path).sort()
/** The index holds `n` files sent earlier. */
const fill = (n: number, repo_id: string | null = null) => {
  for (let i = 0; i < n; i++) db.table(FILES).push({ project_id: P, repo_id, file_path: `old/${i}.ts`, indexed_at: repo_id ? '2026-12-24T00:00:00Z' : null })
}

describe.each(['sync', 'admin'])('a second upload (%s)', (route) => {
  it('pays only for the part that changed', async () => {
    expect(await send('src/math.ts', `${ADD}\n${SUB}`, {}, route)).toMatchObject({ chunks: 2, index: 'upload' })
    expect(embedded).toEqual(['src/math.ts::add', 'src/math.ts::sub'])
    embedded = []
    expect(await send('src/math.ts', `${ADD}\n${SUB}`, {}, route)).toMatchObject({ chunks: 2, index: 'upload' })
    expect(embedded).toEqual([])
    expect(await send('src/math.ts', `${ADD}\n${SUB.replace('a - b', 'b - a')}`, {}, route)).toMatchObject({ chunks: 2, index: 'upload' })
    expect(embedded).toEqual(['src/math.ts::sub'])
    expect(listed()).toEqual(['src/math.ts'])
  })
})

describe('what is gone from the file', () => {
  it('leaves the index: a function, then all of it', async () => {
    await send('src/math.ts', `${ADD}\n${SUB}`)
    expect((await send('src/math.ts', ADD)).chunks).toBe(1)
    expect(live('src/math.ts')).toEqual(['add'])
    const empty = await send('src/math.ts', '')
    expect([empty.chunks, empty.chunk_errors, live('src/math.ts'), listed()]).toEqual([0, undefined, [], []])
  })
  it('stays while the new version is not stored', async () => {
    await send('src/math.ts', `${ADD}\n${SUB}`)
    embedFails = 'OPENAI_API_KEY not set'
    const again = await send('src/math.ts', `${ADD}\nexport function mul(a: number, b: number) {\n  return a * b\n}\n`)
    expect(again).toMatchObject({ chunks: 1, chunk_errors: ['OPENAI_API_KEY not set'] })
    expect(live('src/math.ts')).toEqual(['add', 'sub'])
  })
  it('a file that could not be stored at all is not listed as sent', async () => {
    embedFails = 'OPENAI_API_KEY not set'
    expect(await send('src/math.ts', ADD)).toEqual({ file_path: 'src/math.ts', chunks: 0, chunk_errors: ['OPENAI_API_KEY not set'] })
    expect(listed()).toEqual([])
  })
})

describe("the plan's file limit", () => {
  it('takes the last file there is room for, and says why the next one is not taken', async () => {
    fill(299)
    expect((await send('src/last.ts', ADD)).chunks).toBe(1)
    const next = await send('src/next.ts', ADD)
    expect(next).toMatchObject({ chunks: 0, skipped: 'file_limit', limit: 300, chunk_errors: [expect.stringContaining('It holds 300 files, the most its plan allows')] })
    expect([next.index, live('src/next.ts'), embedded]).toEqual([undefined, [], ['src/last.ts::add']])
    // A file the index holds is still updated.
    expect((await send('src/last.ts', SUB)).chunks).toBe(1)
    expect(live('src/last.ts')).toEqual(['sub'])
    plan = async () => ({ id: 'indie' })
    expect((await send('src/next.ts', ADD)).chunks).toBe(1)
  })
  it('counts what a connected repo has, also while the list of its files is still filling', async () => {
    db.table('project_repos').push({ id: 'r1', project_id: P, indexing_enabled: true, index_files_indexed: 300 })
    fill(20, 'r1')
    expect((await send('src/next.ts', ADD)).skipped).toBe('file_limit')
    db.table('project_repos')[0]!.index_files_indexed = 20
    // Tried and never read: it takes no room.
    for (let i = 0; i < 300; i++) db.table(FILES).push({ project_id: P, repo_id: 'r1', file_path: `bad/${i}.ts`, indexed_at: null, failed_at: '2026-12-24T00:00:00Z' })
    expect((await send('src/next.ts', ADD)).chunks).toBe(1)
  })
  it("a server's own limit is named", async () => {
    ENV.MUSHI_REPO_INDEX_SWEEP_FILE_CAP = '2'
    fill(2)
    expect((await send('src/next.ts', ADD)).chunk_errors![0]).toContain('this server allows (MUSHI_REPO_INDEX_SWEEP_FILE_CAP)')
  })
  it('a file moves to its path in the repo in a full index, and only in place of its old entry', async () => {
    fill(299)
    await send('app.ts', ADD)
    expect((await send('src/app.ts', ADD, { formerPath: 'app.ts' })).chunks).toBe(1)
    expect([live('app.ts'), live('src/app.ts')]).toEqual([[], ['add']])
    expect((await send('lib/app.ts', ADD, { formerPath: 'app.ts' })).skipped).toBe('file_limit')
    db.table('project_repos').push({ id: 'r1', project_id: P, indexing_enabled: true, index_files_indexed: 0 })
    expect((await send('x/src/app.ts', ADD, { formerPath: 'src/app.ts' })).skipped).toBe('file_limit')
  })
  it('a plan that cannot be read is neither the free plan nor no limit', async () => {
    plan = async () => { throw new Error('connection refused') }
    const { skipped, chunk_errors } = await send('src/next.ts', ADD)
    expect([skipped, chunk_errors]).toEqual([undefined, [expect.stringContaining('could not check')]])
    expect(embedded).toEqual([])
  })
})
