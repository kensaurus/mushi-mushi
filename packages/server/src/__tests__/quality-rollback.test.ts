/**
 * FILE: packages/server/src/__tests__/quality-rollback.test.ts
 * PURPOSE: "Revert this fix" and "Roll back this release" (ADR 0102): each
 *          answers with the steps it ran and why one failed; a revert is
 *          refused when a later commit touched the same files; asking twice
 *          returns the open revert; a release redeploys the commit before it
 *          only when the app set a deploy workflow. A rollback freezes merges
 *          on the repo until its revert merges or a person lifts it.
 */

import { describe, expect, it } from 'vitest'
import { revertFix, rollbackBranchName, rollbackRelease, type RevertFixAttempt, type RollbackGithub } from '../../supabase/functions/_shared/quality-rollback.ts'
import { activeFreezes, freezeMessage, liftFreeze } from '../../supabase/functions/_shared/quality-gate-read.ts'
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
    // The stored row is the freeze, and the result says so.
    const freeze = r.steps.find((s) => s.label === 'Freeze merges')!
    expect(freeze.status).toBe('done')
    expect(freeze.detail).toContain('until the revert pull request merges')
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
    expect(r.steps.find((s) => s.label === 'Redeploy the version before')!.detail).toContain('403 Resource not accessible')
    expect(findQueries(queries, 'release_rollbacks', 'insert')[0].payload).toMatchObject({ state: 'partial' })
  })

  it('a release that is not merged has nothing to roll back', async () => {
    const { db: d, queries } = db()
    const r = await rollbackRelease(d, gh(), { train: { ...train, state: 'testing', merge_sha: null }, workflowPath: null, userId: 'u1', now: NOW })
    expect(r.ok).toBe(false)
    expect(findQueries(queries, 'release_rollbacks', 'insert')).toEqual([])
  })
})

describe('the freeze after a rollback', () => {
  const row = (over: Record<string, unknown> = {}) => ({ id: 'r1', repo: 'acme/app', merge_sha: 'fedcba9876543210', revert_pr_url: 'https://github.com/acme/app/pull/99', created_at: '2026-12-04T02:00:00Z', ...over })
  function freezeDb(rows: Array<Record<string, unknown>>, error?: { code: string; message: string }) {
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'release_rollbacks' && q.op === 'select') return error ? { data: null, error } : { data: rows }
      if (q.table === 'release_rollbacks' && q.op === 'update') return { data: [{ id: 'r1' }] }
      return { data: null }
    })
  }

  it('an open rollback freezes its repo, and only that repo', async () => {
    const { db: d } = freezeDb([row()])
    const open = await activeFreezes(d, { projectId: 'p1', repo: 'ACME/app', isMerged: async () => false, now: NOW })
    expect(open).toHaveLength(1)
    expect(freezeMessage(open[0]!)).toContain('until its revert pull request merges')
    const { db: d2 } = freezeDb([row()])
    expect(await activeFreezes(d2, { projectId: 'p1', repo: 'acme/other', now: NOW })).toEqual([])
  })

  it('lifts itself once the revert pull request merged', async () => {
    const { db: d, queries } = freezeDb([row()])
    expect(await activeFreezes(d, { projectId: 'p1', repo: 'acme/app', isMerged: async () => true, now: NOW })).toEqual([])
    const lift = findQueries(queries, 'release_rollbacks', 'update')[0]
    expect(lift.payload).toMatchObject({ lifted_at: NOW.toISOString(), lift_reason: 'The revert pull request merged.' })
  })

  it('stays when GitHub cannot say, and when there is no revert pull request to wait for', async () => {
    const { db: d } = freezeDb([row(), row({ id: 'r2', revert_pr_url: null })])
    const open = await activeFreezes(d, { projectId: 'p1', isMerged: async () => null, now: NOW })
    expect(open.map((f) => f.id)).toEqual(['r1', 'r2'])
    expect(freezeMessage(open[1]!)).toContain('until an owner or admin lifts the freeze')
  })

  it('a server without the freeze columns has no freeze', async () => {
    const { db: d } = freezeDb([], { code: '42703', message: 'column lifted_at does not exist' })
    expect(await activeFreezes(d, { projectId: 'p1', now: NOW })).toEqual([])
  })

  it('a person lifts it with a reason, only while it is open', async () => {
    const { db: d, queries } = freezeDb([row()])
    expect(await liftFreeze(d, { projectId: 'p1', id: 'r1', userId: 'u1', reason: 'revert merged by hand', now: NOW })).toBe(true)
    const q = findQueries(queries, 'release_rollbacks', 'update')[0]
    expect(q.payload).toMatchObject({ lifted_by: 'u1', lift_reason: 'revert merged by hand' })
    expect(q.filters).toEqual(expect.arrayContaining([{ method: 'is', args: ['lifted_at', null] }, { method: 'eq', args: ['project_id', 'p1'] }]))
  })
})
