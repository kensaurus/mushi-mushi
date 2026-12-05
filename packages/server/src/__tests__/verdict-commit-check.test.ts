/**
 * FILE: verdict-commit-check.test.ts
 * PURPOSE: "Check this commit" on an agent's "already fixed" (ADR 0104):
 *          each answer the report page can get, and only the agent's own
 *          commit is read.
 *
 * Live walk 2026-12-04 (P2): the page said "nothing confirmed it" and the
 * person checked eleven commits by hand outside Mushi.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { checkVerdictCommit, type CommitCheckDeps } from '../../supabase/functions/_shared/verdict-commit-check.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const P = 'p1'
const REPORT = { id: 'r1', project_id: P, created_at: '2026-12-01T00:00:00Z' }
const SHA = '9af682825f2a1b'
const REF = { owner: 'acme', repo: 'app' }

function db(reason: string | null = `Mushi verdict: already_fixed. Fixed by commit ${SHA} (#1346).`) {
  return makeFakeDb({
    fix_attempts: reason === null ? [] : [{ id: 'a1', report_id: 'r1', project_id: P, status: 'failed', failure_category: 'already_fixed', error: reason, created_at: '2026-12-04T01:00:00Z' }],
  })
}

function deps(over: Partial<CommitCheckDeps> = {}, commit: Awaited<ReturnType<CommitCheckDeps['readCommit']>> = { sha: `${SHA}000000`, committedAt: '2026-12-02T00:00:00Z', files: ['a.tsx'], onDefaultBranch: true }) {
  const readCommit = vi.fn(async () => commit)
  return { readCommit, deps: { refs: async () => [REF], tokenFor: async () => async () => 'tok', readCommit, ...over } as CommitCheckDeps }
}

describe('checkVerdictCommit', () => {
  it('on the default branch: offers the close with the commit as evidence', async () => {
    const d = deps()
    const res = await checkVerdictCommit(db() as never, REPORT, d.deps)
    expect(res.state).toBe('on_default')
    expect(res.message).toBe('Commit 9af682825 is on the default branch of acme/app.')
    expect(res.closeNote).toContain('commit 9af682825 on the default branch of acme/app')
    expect(res.commitUrl).toBe(`https://github.com/acme/app/commit/${SHA}000000`)
    // Only the agent's own commit is read.
    expect(d.readCommit).toHaveBeenCalledWith('tok', REF, SHA)
  })

  it('says when the commit is older than the report', async () => {
    const d = deps({}, { sha: SHA, committedAt: '2026-11-01T00:00:00Z', files: [], onDefaultBranch: true })
    const res = await checkVerdictCommit(db() as never, REPORT, d.deps)
    expect(res.message).toContain('older than the report')
  })

  it('not on the default branch: no close offered', async () => {
    const d = deps({}, { sha: SHA, committedAt: null, files: [], onDefaultBranch: false })
    const res = await checkVerdictCommit(db() as never, REPORT, d.deps)
    expect(res.state).toBe('not_on_default')
    expect(res.closeNote).toBeNull()
  })

  it('no GitHub, no access, not readable, no commit named: each says so', async () => {
    expect((await checkVerdictCommit(db() as never, REPORT, deps({ refs: async () => [] }).deps)).state).toBe('no_github')
    expect((await checkVerdictCommit(db() as never, REPORT, deps({ tokenFor: async () => async () => null }).deps)).state).toBe('no_access')
    expect((await checkVerdictCommit(db() as never, REPORT, deps({}, null).deps)).state).toBe('not_found')
    expect((await checkVerdictCommit(db('Mushi verdict: already_fixed. It works now.') as never, REPORT, deps().deps)).state).toBe('no_commit')
    expect((await checkVerdictCommit(db(null) as never, REPORT, deps().deps)).state).toBe('no_commit')
  })
})
