/** Reading many files in one GitHub request (_shared/github-blobs.ts). */
import { describe, expect, it } from 'vitest'
import { blobGroups, githubCallsLeft, readRepoFiles } from '../../supabase/functions/_shared/github-blobs.ts'

const at = { token: 't', owner: 'acme', repo: 'app', ref: 'c0ffee' }

function github(answer: (query: string) => Response, contents: Record<string, Response | (() => Response)> = {}) {
  const calls: string[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push(url)
    if (url.endsWith('/graphql')) return answer((JSON.parse(String(init?.body)) as { query: string }).query)
    const path = decodeURIComponent(/contents\/(.+)\?ref=/.exec(url)?.[1] ?? '')
    const hit = contents[path]
    return typeof hit === 'function' ? hit() : hit ?? new Response('', { status: 404 })
  }
  return { fetchImpl, calls }
}
const blobs = (repository: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ data: { repository } }), { headers })
const blob = (text: string | null, over = {}) => ({ oid: 'id', isBinary: false, isTruncated: false, text, ...over })

describe('readRepoFiles', () => {
  it('reads every file with one request, by blob id, in the order given', async () => {
    let asked = ''
    const { fetchImpl, calls } = github((q) => ((asked = q), blobs({ f0: blob('one'), f1: blob('two') }, { 'x-ratelimit-remaining': '4321' })))
    const out = await readRepoFiles({ ...at, fetchImpl }, [{ path: 'src/a.ts', sha: 'aaa' }, { path: 'src/b.ts', sha: 'bbb' }])
    expect(out).toEqual({ reads: [{ path: 'src/a.ts', sha: 'aaa', text: 'one' }, { path: 'src/b.ts', sha: 'bbb', text: 'two' }], remaining: 4321 })
    expect(calls).toHaveLength(1)
    expect(asked).toContain('f0: object(oid: "aaa")')
  })

  it('a file without a blob id is asked for by path, and its id comes back', async () => {
    let asked = ''
    const { fetchImpl } = github((q) => ((asked = q), blobs({ f0: blob('one', { oid: 'found' }) })))
    const out = await readRepoFiles({ ...at, fetchImpl }, [{ path: 'src/a "b".ts', sha: null }])
    expect(asked).toContain('object(expression: "c0ffee:src/a \\"b\\".ts")')
    expect(out.reads[0]).toEqual({ path: 'src/a "b".ts', sha: 'found', text: 'one' })
  })

  it('cut, binary or missing text is read one by one', async () => {
    const { fetchImpl, calls } = github(
      () => blobs({ f0: blob('cut', { isTruncated: true }), f1: blob(null, { isBinary: true }), f2: null }),
      { 'a.ts': new Response('whole a'), 'b.ts': new Response('has \u0000 nul') },
    )
    const out = await readRepoFiles({ ...at, fetchImpl }, ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, sha: `id-${path}` })))
    expect(out.reads).toEqual([
      { path: 'a.ts', sha: 'id-a.ts', text: 'whole a' },
      { path: 'b.ts', sha: 'id-b.ts', text: 'has \u0000 nul' },
      { path: 'c.ts', sha: 'id-c.ts', skip: 'error', detail: 'contents fetch 404 for c.ts' },
    ])
    expect(calls).toHaveLength(4)
  })

  it('a 404 is a failed read, with or without a blob id: only a complete tree says a file is gone', async () => {
    const { fetchImpl } = github(() => blobs({ f0: null, f1: null }))
    const out = await readRepoFiles({ ...at, fetchImpl }, [{ path: 'a.ts', sha: 'x' }, { path: 'b.ts', sha: null }])
    expect(out.reads.map((r) => 'skip' in r && r.skip)).toEqual(['error', 'error'])
  })

  it('a refused query falls back to single reads; a failed read is not a missing file', async () => {
    const { fetchImpl } = github(() => new Response('no', { status: 403 }), {
      'a.ts': new Response('one', { headers: { 'x-ratelimit-remaining': '1999' } }),
      'b.ts': new Response('busy', { status: 502 }),
    })
    const out = await readRepoFiles({ ...at, fetchImpl }, [{ path: 'a.ts', sha: 'x' }, { path: 'b.ts', sha: 'y' }])
    expect(out.reads).toEqual([{ path: 'a.ts', sha: 'x', text: 'one' }, { path: 'b.ts', sha: 'y', skip: 'error', detail: 'contents fetch 502 for b.ts' }])
    expect(out.remaining).toBe(1999)
  })

  it('both ways give the same text for a file with a byte order mark', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61])
    const viaQuery = github(() => blobs({ f0: blob('\uFEFFa') }))
    const viaFile = github(() => new Response('', { status: 500 }), { 'a.ts': new Response(bytes) })
    const one = await readRepoFiles({ ...at, fetchImpl: viaQuery.fetchImpl }, [{ path: 'a.ts', sha: 'x' }])
    const two = await readRepoFiles({ ...at, fetchImpl: viaFile.fetchImpl }, [{ path: 'a.ts', sha: 'x' }])
    expect(one.reads).toEqual(two.reads)
    expect(one.reads[0]).toMatchObject({ text: 'a' })
  })
})

describe('blobGroups', () => {
  it('at most 50 files and about 1 MB per request; a large file goes alone', () => {
    const small = Array.from({ length: 120 }, (_, i) => ({ path: `f${i}`, sha: 'x', size: 100 }))
    expect(blobGroups(small).map((g) => g.length)).toEqual([50, 50, 20])
    expect(blobGroups([400_000, 400_000, 400_000].map((size, i) => ({ path: `l${i}`, sha: 'x', size }))).map((g) => g.length)).toEqual([2, 1])
  })
})

describe('githubCallsLeft', () => {
  const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status })
  it('the lower of the two allowances, or null when GitHub does not say', async () => {
    expect(await githubCallsLeft('t', answer({ resources: { core: { remaining: 4000 }, graphql: { remaining: 1500 } } }))).toBe(1500)
    expect(await githubCallsLeft('t', answer({}, 500))).toBeNull()
    expect(await githubCallsLeft('t', async () => { throw new Error('down') })).toBeNull()
  })
})
