/**
 * ADR 0082: `mushi work` closes a report the agent calls "already fixed" only
 * when the commit it names is on the base branch, newer than the report, and
 * changes a file the report names. Before, any commit on the base branch
 * closed it, however old and whatever it changed.
 */
import { describe, expect, it } from 'vitest'
import { namedCommitProof, type Proc } from './work.js'
import { filesNamedByReport, judgeNamedCommit } from './already-fixed-proof.js'

const proc = (code: number, stdout = ''): Proc => ({ code, stdout, stderr: '', timedOut: false }) as Proc

function fakeGit(o: { onBase: boolean; date: string; files: string[] }) {
  const calls: string[][] = []
  const run = async (_cmd: string, args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'merge-base') return proc(o.onBase ? 0 : 1)
    if (args.includes('--format=%cI')) return proc(0, `${o.date}\n`)
    if (args.includes('--name-only')) return proc(0, `${o.files.join('\n')}\n`)
    return proc(1)
  }
  return { run: run as never, calls }
}

const detail = { summary: 'Cart total is NaN', description: 'TypeError at src/cart/total.ts:42', component: null, created_at: '2026-12-01T09:00:00Z', stage2_analysis: null }
const said = 'Mushi verdict: already_fixed. Fixed in 4f1e2d3c on main.'

describe('namedCommitProof', () => {
  it('proves it with a newer commit on the base branch that changes the named file', async () => {
    const g = fakeGit({ onBase: true, date: '2026-12-01T12:00:00Z', files: ['src/cart/total.ts'] })
    expect(await namedCommitProof('/wt', 'main', detail, said, g.run)).toMatchObject({ ok: true, sha: '4f1e2d3c' })
    expect(g.calls[0]).toEqual(['merge-base', '--is-ancestor', '4f1e2d3c', 'origin/main'])
  })

  it('an old commit on the base branch no longer closes the report', async () => {
    const g = fakeGit({ onBase: true, date: '2026-11-01T00:00:00Z', files: ['src/cart/total.ts'] })
    expect(await namedCommitProof('/wt', 'main', detail, said, g.run)).toMatchObject({ ok: false, reason: expect.stringContaining('older than the report') })
  })

  it('a commit that changes other files, or none named, does not prove it', async () => {
    const other = fakeGit({ onBase: true, date: '2026-12-01T12:00:00Z', files: ['README.md'] })
    expect((await namedCommitProof('/wt', 'main', detail, said, other.run)).ok).toBe(false)
    expect(await namedCommitProof('/wt', 'main', detail, 'Mushi verdict: already_fixed. It works.', other.run)).toEqual({ ok: false, reason: 'the agent named no commit that fixed it' })
  })
})

// The same cases the server suite runs on its copy (packages/server already-fixed-proof.test.ts).
describe('the CLI copy of the proof rules', () => {
  it('reads named files and judges a commit like the server', () => {
    expect(filesNamedByReport({ description: 'at webpack:///./src/cart/total.ts:42:7 (https://example.com/app.js)' })).toEqual(['src/cart/total.ts'])
    const commit = { sha: '4f1e2d3c9a8b', committedAt: '2026-12-01T12:00:00Z', onDefaultBranch: true, files: ['src/cart/total.ts'] }
    expect(judgeNamedCommit(commit, { createdAt: '2026-12-01T09:00:00Z', named: ['src/cart/total.ts'] }).ok).toBe(true)
    expect(judgeNamedCommit({ ...commit, onDefaultBranch: false }, { createdAt: '2026-12-01T09:00:00Z', named: ['src/cart/total.ts'] }).ok).toBe(false)
  })
})
