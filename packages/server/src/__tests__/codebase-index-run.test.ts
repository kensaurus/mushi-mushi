/**
 * Putting files into the codebase index (_shared/codebase-index-run.ts), run
 * for real against an in-memory database, with GitHub and the embedder faked.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { clearFormerUpload, indexFiles, loadIndexState, noteUploadedFile, removeFromIndex } from '../../supabase/functions/_shared/codebase-index-run.ts'
import type { TreeFile } from '../../supabase/functions/_shared/github-blobs.ts'
import { IndexBudget, planIndexWork } from '../../supabase/functions/_shared/index-work.ts'
import { FILES, PARTS, codeIndexRpc } from './__stubs__/fake-code-index.ts'
import { FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = 'project-1'
const R = 'repo-1'

let db: FakeDb
let source: Record<string, string>
let embedded: string[]
let readPaths: string[]
let failEmbed = false
let failParts = false

beforeEach(() => {
  source = {}
  embedded = []
  readPaths = []
  failEmbed = false
  failParts = false
  db = new FakeDb({}, {
    autoId: true,
    maxRows: 1000,
    uniques: { [FILES]: ['project_id', 'repo_id', 'file_path'] },
    rpc: (fn, args) => codeIndexRpc(db, fn, args),
    rpcError: (fn) => (failParts && fn === 'upsert_codebase_chunks' ? { code: '23514', message: 'write refused' } : null),
  })
})

const shaOf = (path: string) => `sha:${source[path]}`
const tree = (): TreeFile[] => Object.keys(source).map((path) => ({ path, sha: shaOf(path), size: source[path]!.length }))
const bigBudget = () => new IndexBudget({ files: 1000, work: 1_000_000, ms: 1_000_000 })

async function run(opts: { files?: TreeFile[]; budget?: IndexBudget; remaining?: number | null } = {}) {
  const state = await loadIndexState(db as never, P, R)
  return indexFiles(db as never, {
    projectId: P,
    repoId: R,
    files: opts.files ?? planIndexWork({ files: tree(), state, framePaths: [], planCap: 1000 }),
    state,
    budget: opts.budget ?? bigBudget(),
    read: async (files) => {
      readPaths.push(...files.map((f) => f.path))
      return {
        reads: files.map((f) => {
          const text = source[f.path]
          if (text === 'STOPPED') throw new Error('run stopped')
          if (text === undefined) return { path: f.path, sha: f.sha, skip: 'unstorable' as const }
          if (text === 'BROKEN') return { path: f.path, sha: f.sha, skip: 'error' as const, detail: 'contents fetch 502' }
          return { path: f.path, sha: f.sha, text }
        }),
        remaining: opts.remaining ?? null,
      }
    },
    embed: async (texts) => {
      if (failEmbed) throw new Error('embedder down')
      embedded.push(...texts)
      return texts.map(() => [0.1, 0.2])
    },
  })
}
const live = (path?: string): Row[] => db.table(PARTS).filter((r) => r.tombstoned_at === null && (!path || r.file_path === path))
const recorded = (path: string) => db.table(FILES).find((r) => r.file_path === path && r.repo_id === R)

const TWO = 'export function one() {\n  return 1\n}\n\nexport function two() {\n  return 2\n}\n'
const ONE = 'export function one() {\n  return 1\n}\n'

describe('indexFiles', () => {
  it('stores the parts, then the blob id; the next run reads nothing', async () => {
    source = { 'src/a.ts': TWO, 'src/b.ts': ONE }
    const first = await run()
    expect(first).toMatchObject({ done: ['src/a.ts', 'src/b.ts'], embedFailures: 0, writeFailures: 0, stopped: null })
    expect(first.inserted).toBe(live().length)
    expect(recorded('src/a.ts')).toMatchObject({ blob_sha: shaOf('src/a.ts'), parts: live('src/a.ts').length, failed_at: null })
    readPaths = []
    embedded = []
    expect((await run()).done).toEqual([])
    expect(readPaths).toEqual([])
    expect(embedded).toEqual([])
  })

  it('a file from before the blob ids, with the same text, gets only its blob id', async () => {
    source = { 'src/a.ts': TWO }
    await run()
    db.table(FILES).length = 0
    const before = JSON.stringify(live())
    embedded = []
    const again = await run()
    expect(again).toMatchObject({ done: ['src/a.ts'], written: [], inserted: 0, refreshed: 0 })
    expect(embedded).toEqual([])
    expect(JSON.stringify(live())).toBe(before)
    expect(recorded('src/a.ts')?.blob_sha).toBe(shaOf('src/a.ts'))
  })

  it('a function that was removed leaves the index; the others keep their vectors', async () => {
    source = { 'src/a.ts': TWO }
    await run()
    source = { 'src/a.ts': ONE }
    embedded = []
    const res = await run()
    expect(res.removedParts).toBeGreaterThan(0)
    expect(live('src/a.ts').map((r) => r.symbol_name)).not.toContain('two')
    expect(live('src/a.ts').map((r) => r.symbol_name)).toContain('one')
    expect(embedded.some((t) => t.includes('::one'))).toBe(false)
  })

  it('a function that only moved in its file gets its new lines without a new embedding', async () => {
    source = { 'src/a.ts': TWO }
    await run()
    const linesOf = (name: string) => live('src/a.ts').filter((r) => r.symbol_name === name).map((r) => [r.line_start, r.line_end, r.embedding_768])
    const [[start, end, vector]] = linesOf('two') as [[number, number, unknown]]
    source = { 'src/a.ts': `// one\n// two\n// three\n${TWO}` }
    embedded = []
    const res = await run()
    expect(linesOf('two')).toEqual([[start + 3, end + 3, vector]])
    expect(embedded.some((t) => t.includes('::two'))).toBe(false)
    expect(res.written).toEqual(['src/a.ts'])
  })

  it('a function that comes back is live again without a new embedding', async () => {
    source = { 'src/a.ts': TWO }
    await run()
    source = { 'src/a.ts': ONE }
    await run()
    source = { 'src/a.ts': TWO }
    embedded = []
    await run()
    expect(live('src/a.ts').map((r) => r.symbol_name)).toEqual(expect.arrayContaining(['one', 'two']))
    expect(embedded.some((t) => t.includes('::two'))).toBe(false)
  })

  it('a file that was marked as deleted and comes back is live again without a new embedding', async () => {
    source = { 'src/a.ts': TWO, 'src/b.ts': ONE }
    await run()
    const parts = live('src/a.ts').length
    await removeFromIndex(db as never, P, ['src/a.ts'])
    expect(live('src/a.ts')).toEqual([])
    expect(recorded('src/a.ts')).toBeUndefined()
    expect(live('src/b.ts').length).toBeGreaterThan(0)
    embedded = []
    const back = await run()
    expect(back.done).toEqual(['src/a.ts'])
    expect(live('src/a.ts')).toHaveLength(parts)
    expect(embedded).toEqual([])
  })

  it('a file whose read failed keeps its old version, and goes to the back of the queue', async () => {
    source = { 'src/a.ts': ONE }
    await run()
    const old = recorded('src/a.ts')?.blob_sha
    source = { 'src/a.ts': 'BROKEN', 'src/b.ts': ONE }
    const res = await run()
    expect(res).toMatchObject({ done: ['src/b.ts'], fetchErrors: 1, lastFetchError: 'contents fetch 502' })
    expect(live('src/a.ts').length).toBeGreaterThan(0)
    expect(recorded('src/a.ts')).toMatchObject({ blob_sha: old })
    expect(recorded('src/a.ts')?.failed_at).toBeTruthy()
    source['src/c.ts'] = ONE
    readPaths = []
    await run()
    expect(readPaths).toEqual(['src/c.ts', 'src/a.ts'])
  })

  it('no blob id while a part could not be written or embedded', async () => {
    source = { 'src/a.ts': ONE }
    failParts = true
    expect(await run()).toMatchObject({ done: [], inserted: 0 })
    expect(recorded('src/a.ts')?.blob_sha ?? null).toBeNull()
    failParts = false
    failEmbed = true
    expect(await run()).toMatchObject({ done: [], stopped: 'embedding' })
    expect(recorded('src/a.ts')?.blob_sha ?? null).toBeNull()
    failEmbed = false
    expect((await run()).done).toEqual(['src/a.ts'])
  })

  it('a file with nothing to index is remembered, and its old parts leave', async () => {
    source = { 'src/a.ts': ONE }
    await run()
    const files = [{ path: 'src/a.ts', sha: 'too-large-now' }]
    delete source['src/a.ts']
    expect(await run({ files })).toMatchObject({ unstorable: 1, done: ['src/a.ts'] })
    expect(live('src/a.ts')).toEqual([])
    expect(recorded('src/a.ts')).toMatchObject({ blob_sha: 'too-large-now', parts: 0 })
  })

  it('ends when the budget is used, with every finished file recorded', async () => {
    source = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.ts`, ONE]))
    const res = await run({ budget: new IndexBudget({ files: 30, work: 1_000_000, ms: 1_000_000 }) })
    expect(res.stopped).toBe('budget')
    expect(res.done).toHaveLength(30)
    expect(db.table(FILES).filter((r) => r.blob_sha)).toHaveLength(30)
    const rest = await run()
    expect(rest).toMatchObject({ stopped: null })
    expect(rest.done).toHaveLength(30)
  })

  it('large files go in small groups, so that a run can end between them', async () => {
    source = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/f${i}.ts`, ONE]))
    const files = tree().map((f) => ({ ...f, size: 40_000 }))
    const res = await run({ files, budget: new IndexBudget({ files: 100, work: 1, ms: 1_000_000 }) })
    expect(res).toMatchObject({ stopped: 'budget', done: ['src/f0.ts', 'src/f1.ts'] })
  })

  it('a very large file goes alone, and is read last if the run did not survive it', async () => {
    source = { 'src/big.ts': ONE, 'src/a.ts': TWO }
    const files = tree().map((f) => ({ ...f, size: f.path === 'src/big.ts' ? 400_000 : 100 }))
    source['src/big.ts'] = 'STOPPED'
    await expect(run({ files })).rejects.toThrow('run stopped')
    const state = await loadIndexState(db as never, P, R)
    expect(planIndexWork({ files, state, framePaths: ['src/big.ts'], planCap: 1000 }).map((f) => f.path)).toEqual(['src/a.ts', 'src/big.ts'])
    source['src/big.ts'] = ONE
    await run({ files })
    expect(recorded('src/big.ts')).toMatchObject({ failed_at: null, parts: 1 })
  })

  it('ends when few GitHub calls are left for the hour', async () => {
    source = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/f${i}.ts`, ONE]))
    const res = await run({ remaining: 1999 })
    expect(res.stopped).toBe('github_calls')
    expect(res.done).toHaveLength(25)
  })

  it('two parts of one name share a row and are not embedded again on every run', async () => {
    source = { 'src/a.ts': 'export function same() {\n  return 1\n}\n\nexport function same() {\n  return 2\n}\n' }
    await run()
    db.table(FILES).length = 0
    embedded = []
    await run()
    expect(embedded).toEqual([])
  })
})

describe('files sent with `mushi index`', () => {
  it('are marked as sent, and the mark goes when a sweep indexes the file from the repo', async () => {
    source = { 'src/a.ts': ONE }
    await run()
    await noteUploadedFile(db as never, P, 'src/a.ts')
    const state = await loadIndexState(db as never, P, R)
    expect(state.get('src/a.ts')).toMatchObject({ uploaded: true, sha: null, live: true })
    await run()
    expect((await loadIndexState(db as never, P, R)).get('src/a.ts')).toMatchObject({ uploaded: false, sha: shaOf('src/a.ts') })
  })
  describe('under the path of an older version', () => {
    const live = (path: string) => db.table(PARTS).filter((r) => r.file_path === path && r.tombstoned_at === null).length
    const stored = (...paths: string[]) => {
      for (const file_path of paths) {
        db.table(PARTS).push({ id: file_path, project_id: P, file_path, symbol_name: null, tombstoned_at: null })
      }
    }

    it('lose that entry when the file comes in under its path in the repo, also a second time', async () => {
      stored('app.ts', 'src/app.ts', 'lib/a.ts')
      for (let i = 0; i < 2; i++) {
        await clearFormerUpload(db as never, P, 'src/app.ts', 'app.ts')
        expect([live('app.ts'), live('src/app.ts'), live('lib/a.ts')]).toEqual([0, 1, 1])
      }
    })

    it('keep it in an app with a repo, and when the repo was read for that path', async () => {
      stored('app.ts')
      db.table('project_repos').push({ id: R, project_id: P })
      await clearFormerUpload(db as never, P, 'src/app.ts', 'app.ts')
      expect(live('app.ts')).toBe(1)
      db.table('project_repos').length = 0
      db.table(FILES).push({ project_id: P, repo_id: R, file_path: 'app.ts' })
      await clearFormerUpload(db as never, P, 'src/app.ts', 'app.ts')
      expect(live('app.ts')).toBe(1)
    })

    it('keep every entry that is not the end of the new path', async () => {
      stored('other.ts', 'src/app.ts', 'pp.ts')
      for (const former of ['other.ts', 'src/app.ts', 'pp.ts', '']) await clearFormerUpload(db as never, P, 'src/app.ts', former)
      expect([live('other.ts'), live('src/app.ts'), live('pp.ts')]).toEqual([1, 1, 1])
    })
  })
})
