/** An excerpt from the code index says when it was read (_shared/index-age.ts). */
import { describe, expect, it } from 'vitest'
import { buildFullFileContext, rankContextCandidates } from '../../supabase/functions/_shared/fix-context.ts'
import { indexAgeLine, withReadTimes } from '../../supabase/functions/_shared/index-age.ts'
import { formatCodeContext } from '../../supabase/functions/_shared/rag.ts'
import { FakeDb } from './__stubs__/fake-supabase.ts'

const NOW = Date.parse('2026-12-24T12:00:00Z')
const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000).toISOString()

describe('the age of an index excerpt', () => {
  it('in whole days, and nothing when the time is unknown', () => {
    expect(indexAgeLine('2026-12-24T01:00:00Z', NOW)).toBe('From the code index, as of today. The file may have changed since.')
    expect(indexAgeLine('2026-12-23T01:00:00Z', NOW)).toContain('as of yesterday.')
    expect(indexAgeLine('2026-12-12T01:00:00Z', NOW)).toContain('as of 12 days ago.')
    expect(indexAgeLine(null, NOW)).toBe('')
    expect(indexAgeLine('not a time', NOW)).toBe('')
  })

  it('comes from the file\'s row, else from its parts; a failed lookup only leaves it out', async () => {
    const seed = {
      project_codebase_index_files: [{ project_id: 'p', file_path: 'a.ts', indexed_at: '2026-12-20T00:00:00Z' }],
      project_codebase_files: [
        { project_id: 'p', file_path: 'a.ts', last_modified: '2026-10-01T00:00:00Z', tombstoned_at: null },
        { project_id: 'p', file_path: 'b.ts', last_modified: '2026-11-01T00:00:00Z', tombstoned_at: null },
        { project_id: 'p', file_path: 'b.ts', last_modified: '2026-11-05T00:00:00Z', tombstoned_at: null },
      ],
    }
    const files = ['a.ts', 'b.ts', 'c.ts'].map((filePath) => ({ filePath }))
    expect(await withReadTimes(new FakeDb(seed) as never, 'p', files)).toEqual([
      { filePath: 'a.ts', readAt: '2026-12-20T00:00:00Z' }, { filePath: 'b.ts', readAt: '2026-11-05T00:00:00Z' }, { filePath: 'c.ts' },
    ])
    // A file with a recorded version was the same at the last sweep that found nothing different.
    const row = { project_id: 'p', file_path: 'a.ts', repo_id: 'r', blob_sha: 'x', failed_at: null, indexed_at: '2026-09-01T00:00:00Z' }
    const at = async (file: object, repo: object) => (await withReadTimes(new FakeDb({
      project_codebase_index_files: [{ ...row, ...file }],
      project_repos: [{ id: 'r', project_id: 'p', index_files_behind: 0, index_swept_at: '2026-12-23T00:00:00Z', ...repo }],
    }) as never, 'p', [{ filePath: 'a.ts' }]))[0]?.readAt
    expect(await at({}, {})).toBe('2026-12-23T00:00:00Z')
    expect(await at({}, { index_files_behind: 3 })).toBe('2026-09-01T00:00:00Z')
    expect(await at({ failed_at: '2026-12-22T00:00:00Z' }, {})).toBe('2026-09-01T00:00:00Z')
    expect(await withReadTimes({ from: () => { throw new Error('down') } } as never, 'p', files)).toEqual(files)
  })

  it('the text for an agent carries it, one line per excerpt', () => {
    const file = { filePath: 'a.ts', preview: 'const a = 1', similarity: 0.9 }
    expect(formatCodeContext([{ ...file, readAt: ago(3) }])).toBe('--- a.ts (similarity: 0.90) ---\nFrom the code index, as of 3 days ago. The file may have changed since.\nconst a = 1')
    expect(formatCodeContext([file])).toBe('--- a.ts (similarity: 0.90) ---\nconst a = 1')
  })

  it('a fix shows it for an excerpt from the index, not for a file read from GitHub', async () => {
    const candidates = rankContextCandidates({
      literalHits: new Map(), indexLiteralHits: new Map(), framePaths: [], indexFramePaths: [],
      rag: [{ filePath: 'src/a.ts', similarity: 0.9, preview: 'const a = 1', lineStart: 1, lineEnd: 1, readAt: ago(5) }],
      attribute: () => 'target', pinnedPaths: [],
    })
    expect((await buildFullFileContext(candidates, null)).text).toContain('as of 5 days ago')
    const read = async () => ({ kind: 'exists' as const, contents: 'const a = 2\n' })
    expect((await buildFullFileContext(candidates, read as never)).text).not.toContain('From the code index')
  })
})
