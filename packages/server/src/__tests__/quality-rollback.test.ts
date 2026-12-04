/**
 * FILE: packages/server/src/__tests__/quality-rollback.test.ts
 * PURPOSE: "Revert this fix" and "Roll back this release" (ADR 0102): each
 *          answers with the steps it ran and why one failed; a revert is
 *          refused when a later commit touched the same files; asking twice
 *          returns the open revert; a release redeploys the commit before it
 *          only when the app set a deploy workflow.
 */

import { describe, expect, it } from 'vitest'
import { revertFix, rollbackBranchName, rollbackRelease, type RevertFixAttempt, type RollbackGithub } from '../../supabase/functions/_shared/quality-rollback.ts'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const NOW = new Date('2026-12-04T03:00:00Z')

function gh(over: Partial<RollbackGithub> = {}): RollbackGithub & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    token: async () => 'tok',
    defaultBranch: async () => 'main',
    prFiles: async () => ['src/Card.tsx', 'src/Card.test.tsx'],
    commitFiles: async () => ({ files: ['src/Card.tsx', 'src/Home.tsx'], parent: 'p0'.padEnd(40, '0') }),
    compare: async () => ({ status: 'ahead', totalCommits: 0, commitsListed: 0, files: [] }),
    openRevert: async (i) => {
      calls.push(`revert:${i.mergeSha.slice(0, 7)}:${i.paths.join(',')}`)
      return { url: 'https://github.com/acme/app/pull/99', number: 99, branch: `mushi/revert-${i.mergeSha.slice(0, 7)}` }
    },
    setBranch: async (_t, _r, b, sha) => {
      calls.push(`branch:${b}@${sha.slice(0, 2)}`)
    },
    dispatch: async (_t, _r, wf, b) => {
      calls.push(`dispatch:${wf}@${b}`)
      return { url: 'https://github.com/acme/app/actions/runs/1' }
    },
    ...over,
  }
}

const merged: RevertFixAttempt = {
  id: 'f1',
  project_id: 'p1',
  pr_url: 'https://github.com/acme/app/pull/11',
  pr_number: 11,
  summary: 'fix: card colour',
  merged_at: '2026-12-03T00:00:00Z',
  merge_commit_sha: 'abcdef1234567890',
  merged_via_pr_number: null,
  merged_via_pr_url: null,
}

function db(prior: Record<string, unknown> | null = null) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_regressions' && q.op === 'select') return { data: prior }
    if (q.table === 'fix_regressions' && q.op === 'insert') return { data: { id: 'reg1' } }
    return { data: null }
  })
}

describe('revertFix', () => {
  it('opens the revert PR for a merged fix and records it as asked by a person', async () => {
    const { db: d, queries } = db()
    const g = gh()
    const r = await revertFix(d, g, { attempt: merged, now: NOW })
    expect(r.ok).toBe(true)
    expect(r.revertPrUrl).toBe('https://github.com/acme/app/pull/99')
    expect(r.steps.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done'])
    expect(g.calls).toEqual(['revert:abcdef1:src/Card.tsx,src/Card.test.tsx'])
    expect(findQueries(queries, 'fix_regressions', 'insert')[0].payload).toMatchObject({ signal: 'person_asked', merge_sha: 'abcdef1234567890' })
    expect(findQueries(queries, 'fix_regressions', 'update').at(-1)!.payload).toMatchObject({ revert_state: 'pr_opened', revert_pr_url: 'https://github.com/acme/app/pull/99' })
  })

  it('asked twice, returns the open revert and opens nothing', async () => {
    const { db: d } = db({ id: 'reg1', revert_state: 'pr_opened', revert_pr_url: 'https://github.com/acme/app/pull/99' })
    const g = gh()
    const r = await revertFix(d, g, { attempt: merged, now: NOW })
    expect(r.ok).toBe(true)
    expect(r.headline).toContain('already open')
    expect(g.calls).toEqual([])
  })

  it('refuses when a later commit touched the same files, and says so', async () => {
    const { db: d, queries } = db()
    const g = gh({ compare: async () => ({ status: 'ahead', totalCommits: 2, commitsListed: 2, files: [{ filename: 'src/Card.tsx' }] }) })
    const r = await revertFix(d, g, { attempt: merged, now: NOW })
    expect(r.ok).toBe(false)
    expect(r.headline).toBe('Not reverted: a later change touched the same files.')
    expect(r.steps.at(-1)!.status).toBe('failed')
    expect(g.calls).toEqual([])
    expect(findQueries(queries, 'fix_regressions', 'update').at(-1)!.payload).toMatchObject({ revert_state: 'not_safe' })
  })

  it('a fix that is not merged has nothing to revert', async () => {
    const { db: d } = db()
    const r = await revertFix(d, gh(), { attempt: { ...merged, merged_at: null, merge_commit_sha: null }, now: NOW })
    expect(r.ok).toBe(false)
    expect(r.steps[0].detail).toContain('not merged')
  })

  it('no GitHub access is a plain failure, not an exception', async () => {
    const { db: d } = db()
    const r = await revertFix(d, gh({ token: async () => null }), { attempt: merged, now: NOW })
    expect(r.ok).toBe(false)
    expect(r.steps.at(-1)!.detail).toContain('Check the GitHub connection')
  })
})

describe('rollbackRelease', () => {
  const train = { id: 't1', project_id: 'p1', repo: 'acme/app', pr_number: 50, state: 'merged', merge_sha: 'fedcba9876543210' }

  it('opens one revert PR for the release and redeploys the commit before it when a workflow is set', async () => {
    const { db: d, queries } = db()
    const g = gh()
    const r = await rollbackRelease(d, g, { train, workflowPath: '.github/workflows/deploy.yml', userId: 'u1', now: NOW })
    expect(r.ok).toBe(true)
    expect(r.revertPrUrl).toBe('https://github.com/acme/app/pull/99')
    expect(r.deployRunUrl).toBe('https://github.com/acme/app/actions/runs/1')
    expect(g.calls).toEqual(['revert:fedcba9:src/Card.tsx,src/Home.tsx', `branch:${rollbackBranchName(train.merge_sha)}@p0`, `dispatch:.github/workflows/deploy.yml@mushi/rollback-fedcba987654`])
    expect(findQueries(queries, 'release_rollbacks', 'insert')[0].payload).toMatchObject({ state: 'done', train_id: 't1', revert_pr_url: 'https://github.com/acme/app/pull/99' })
  })

  it('without a deploy workflow, stops at the revert PR and says the redeploy was skipped', async () => {
    const { db: d } = db()
    const r = await rollbackRelease(d, gh(), { train, workflowPath: null, userId: 'u1', now: NOW })
    expect(r.ok).toBe(true)
    const redeploy = r.steps.find((s) => s.label === 'Redeploy the version before')!
    expect(redeploy.status).toBe('skipped')
    expect(redeploy.detail).toContain('No deploy workflow')
  })

  it('a refused redeploy after an opened revert is partial, with the reason', async () => {
    const { db: d, queries } = db()
    const r = await rollbackRelease(d, gh({ dispatch: async () => { throw new Error('403 Resource not accessible by integration') } }), { train, workflowPath: '.github/workflows/deploy.yml', userId: 'u1', now: NOW })
    expect(r.ok).toBe(true)
    expect(r.steps.at(-1)!.detail).toContain('403 Resource not accessible')
    expect(findQueries(queries, 'release_rollbacks', 'insert')[0].payload).toMatchObject({ state: 'partial' })
  })

  it('a release that is not merged has nothing to roll back', async () => {
    const { db: d, queries } = db()
    const r = await rollbackRelease(d, gh(), { train: { ...train, state: 'testing', merge_sha: null }, workflowPath: null, userId: 'u1', now: NOW })
    expect(r.ok).toBe(false)
    expect(findQueries(queries, 'release_rollbacks', 'insert')).toEqual([])
  })
})
