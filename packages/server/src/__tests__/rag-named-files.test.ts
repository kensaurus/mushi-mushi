/**
 * Which files the code search gives a diagnosis: files the report names come first, and tests do
 * not take the places of source. Measured on 300 shipped bugs: a changed file was among the five
 * for 201 before, for 243 after.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/embeddings.ts', () => ({ createEmbedding: async () => [1] }))

import { getRelevantCodeWithReason, rerankCodeContext } from '../../supabase/functions/_shared/rag.ts'
import { sourceNamedByReport } from '../../supabase/functions/_shared/report-seeds.ts'

const APP = 'p1'
let similar: string[] = []
const hit = (file_path: string, similarity = 0.5) => ({ id: file_path, file_path, symbol_name: null, content_preview: 'x', similarity })

function dbWith(indexed: string[], failRead?: (t: string) => string | null) {
  return makeFakeDb(
    {
      project_settings: [{ project_id: APP, codebase_index_enabled: true }],
      project_repos: [],
      project_codebase_files: indexed.flatMap((file_path) =>
        // A file has one row per part.
        ['a', 'b'].map((symbol_name) => ({ project_id: APP, file_path, symbol_name, tombstoned_at: null }))),
    },
    {
      failRead,
      rpc: (fn, args) => {
        if (fn !== 'match_codebase_files') return null
        const all = args.path_prefix ? [hit(args.path_prefix as string, 0.2)] : similar.map((p) => hit(p))
        return all.slice(0, args.match_count as number)
      },
    },
  )
}
const search = async (db: unknown, named: string[] = []) => (await getRelevantCodeWithReason(db as never, APP, { symptom: 'Pay does nothing', named })).files
const paths = (files: Array<{ filePath: string }>) => files.map((f) => f.filePath)

beforeEach(() => { similar = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'] })

describe('files the report names', () => {
  it('come first, by full path or by the end of it, and once', async () => {
    const db = dbWith(['src/pay/Button.tsx', 'src/b.ts', ...similar])
    expect(paths(await search(db, ['pay/Button.tsx', 'src/b.ts']))).toEqual(['src/pay/Button.tsx', 'src/b.ts', 'src/a.ts', 'src/c.ts', 'src/d.ts'])
  })
  it('a name that fits two files, or none, finds nothing', async () => {
    const db = dbWith(['web/index.ts', 'api/index.ts', ...similar])
    expect(paths(await search(db, ['index.ts', 'src/gone.ts']))).toEqual(similar.slice(0, 5))
  })
  it('an underscore in a name is not a wildcard', async () => {
    const db = dbWith(['src/payXbutton.ts'])
    expect(paths(await search(db, ['pay_button.ts']))).toEqual(similar.slice(0, 5))
  })
  it('take three places at most', async () => {
    const named = ['x/one.ts', 'x/two.ts', 'x/three.ts', 'x/four.ts']
    expect(paths(await search(dbWith(named), named)).filter((p) => p.startsWith('x/'))).toHaveLength(3)
  })
  it('stay first when the page the person was on fits another file better', async () => {
    const files = await search(dbWith(['src/pay/Button.tsx']), ['src/pay/Button.tsx'])
    expect(paths(rerankCodeContext(files, { route: '/a' }))[0]).toBe('src/pay/Button.tsx')
  })
  it('a lookup that fails leaves the search as it was', async () => {
    const db = dbWith(['src/pay/Button.tsx'], (t) => (t === 'project_codebase_files' ? 'down' : null))
    expect(paths(await search(db, ['src/pay/Button.tsx']))).toEqual(similar.slice(0, 5))
  })
  it('are read from the words of the report, never from its last diagnosis', () => {
    expect(sourceNamedByReport({ summary: 'Pay fails', description: 'Tap in src/pay/Button.tsx does nothing', component: 'src/pay/api.ts', stage2_analysis: { rootCause: 'src/guess.ts' } } as never))
      .toEqual(['src/pay/Button.tsx', 'src/pay/api.ts'])
  })
})

it.each([
  ['classify-report/index.ts', 1], ['fix-worker/index.ts', 2], ['_shared/fix-together.ts', 1],
  ['api/routes/report-agent-context.ts', 1], ['api/routes/skills.ts', 1],
])('%s hands the names to the search', (file, times) => {
  const src = readFileSync(new URL(`../../supabase/functions/${file}`, import.meta.url), 'utf8')
  expect(src.match(/named: sourceNamedByReport\(/g)).toHaveLength(times)
})

describe('tests and docs', () => {
  it('take one of the five places while there is source', async () => {
    similar = ['src/a.test.ts', 'e2e/pay.spec.ts', 'src/a.ts', 'src/__tests__/b.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']
    expect(paths(await search(dbWith([])))).toEqual(['src/a.test.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'])
  })
  it('fill the places no source takes, and a named test counts as named', async () => {
    similar = ['src/a.test.ts', 'src/b.test.ts', 'src/a.ts']
    expect(paths(await search(dbWith([])))).toEqual(['src/a.test.ts', 'src/a.ts', 'src/b.test.ts'])
    expect(paths(await search(dbWith(['src/b.test.ts']), ['src/b.test.ts']))).toEqual(['src/b.test.ts', 'src/a.test.ts', 'src/a.ts'])
  })
})
