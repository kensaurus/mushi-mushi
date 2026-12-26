/**
 * A person's own pull request that names a report with "Mushi report: <id>" becomes that report's
 * fix (outside-fix-pr.ts, user-walk J1 2026-12-06): once, only from the same repository, only for a
 * report of that repository with no fix running, and only in the outside_fix_pr_adopt ring.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The flag is ownerOnly: the app in these tests is the owner's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))

import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

type Mod = typeof import('../../supabase/functions/_shared/outside-fix-pr.ts')
type Rollout = typeof import('../../supabase/functions/_shared/rollout.ts')
let mod: Mod
let rollout: Rollout

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  mod = await import('../../supabase/functions/_shared/outside-fix-pr.ts')
  rollout = await import('../../supabase/functions/_shared/rollout.ts')
})
beforeEach(() => rollout.resetRolloutCache())

const P = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const R1 = 'e58a6fe2-0000-4000-8000-000000000001'
const R_OTHER = 'e58a6fe2-0000-4000-8000-000000000002'
const REPO = 'acme/studio'

function seed(opts: { ring?: 0 | 1 | null; attempts?: Array<Record<string, unknown>> } = {}): FakeDb {
  return makeFakeDb(
    {
      reports: [
        { id: R1, project_id: P, status: 'new' },
        { id: R_OTHER, project_id: OTHER, status: 'new' },
      ],
      fix_attempts: opts.attempts ?? [{ id: 'a-failed', report_id: R1, project_id: P, status: 'failed', pr_url: null, pr_state: null, merged_at: null }],
      project_settings: [{ project_id: P, release_ring: opts.ring === undefined ? 0 : opts.ring }],
      release_flags: [],
    },
    { autoId: true },
  )
}

const pr = (over: { body?: string; headRepo?: string; action?: string; number?: number } = {}) => ({
  action: over.action ?? 'opened',
  repository: { full_name: REPO },
  pull_request: {
    html_url: `https://github.com/${REPO}/pull/${over.number ?? 50}`,
    number: over.number ?? 50,
    draft: false,
    body: over.body ?? `Mushi report: ${R1}\n\nHome shows the studio's own error.`,
    head: { ref: 'fix/home-500', sha: 'abc123', repo: { full_name: over.headRepo ?? REPO } },
  },
})
const repoProjects = async (name: string | undefined) => (name === REPO ? [P] : [])
const outside = (db: FakeDb) => (db.tables.fix_attempts ?? []).filter((a) => a.agent === 'outside')

describe('outside fix pull requests', () => {
  it('an opened same-repo PR with the line becomes the open report\'s fix, once', async () => {
    const db = seed()
    const first = await mod.adoptOutsideFixPr(db as never, pr(), repoProjects)
    expect(first.adopted.map((a) => a.reportId)).toEqual([R1])
    expect(outside(db)).toHaveLength(1)
    expect(outside(db)[0]).toMatchObject({
      report_id: R1,
      project_id: P,
      status: 'completed',
      pr_url: `https://github.com/${REPO}/pull/50`,
      pr_number: 50,
      pr_state: 'open',
      branch: 'fix/home-500',
      commit_sha: 'abc123',
    })
    // A second delivery (the body edited) adds nothing.
    const again = await mod.adoptOutsideFixPr(db as never, pr({ action: 'edited' }), repoProjects)
    expect(again.adopted).toEqual([])
    expect(again.skipped).toEqual([{ reportId: R1, why: 'this pull request is already its fix' }])
    expect(outside(db)).toHaveLength(1)
  })

  it('a fork\'s PR is never adopted', async () => {
    const db = seed()
    const res = await mod.adoptOutsideFixPr(db as never, pr({ headRepo: 'someone/studio' }), repoProjects)
    expect(res).toEqual({ adopted: [], skipped: [] })
    expect(outside(db)).toHaveLength(0)
  })

  it('a report of another project is not adopted', async () => {
    const db = seed()
    const res = await mod.adoptOutsideFixPr(db as never, pr({ body: `Mushi report: ${R_OTHER}` }), repoProjects)
    expect(res.skipped).toEqual([{ reportId: R_OTHER, why: 'not a report of this repository' }])
    expect(outside(db)).toHaveLength(0)
  })

  it('a report with a fix running or an open fix PR is left to that fix', async () => {
    for (const a of [
      { status: 'running', pr_url: null, pr_state: null },
      { status: 'completed', pr_url: `https://github.com/${REPO}/pull/12`, pr_state: 'open' },
    ]) {
      const db = seed({ attempts: [{ id: 'live', report_id: R1, project_id: P, merged_at: null, ...a }] })
      const res = await mod.adoptOutsideFixPr(db as never, pr(), repoProjects)
      expect(res.skipped).toEqual([{ reportId: R1, why: 'a fix for it is already running or open' }])
      expect(outside(db)).toHaveLength(0)
    }
  })

  it('an app outside the ring keeps today\'s behaviour', async () => {
    const db = seed({ ring: 1 })
    const res = await mod.adoptOutsideFixPr(db as never, pr(), repoProjects)
    expect(res.skipped).toEqual([{ reportId: R1, why: 'not in the outside_fix_pr_adopt ring' }])
    expect(outside(db)).toHaveLength(0)
  })

  it('a body without the exact line names no report ("Fixes Mushi report <id>" is not the line)', () => {
    expect(mod.outsidePrCandidate(pr({ body: `Fixes Mushi report ${R1}` }))).toBeNull()
    expect(mod.outsidePrCandidate(pr())?.reportIds).toEqual([R1])
  })
})

describe('the GitHub webhook adopts an outside PR before it gives up on it', () => {
  it('handlePullRequestState asks adoptOutsideFixPr when no Mushi fix owns the PR', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
    const handler = src.slice(src.indexOf('async function handlePullRequestState('), src.indexOf('async function handleCheckRun('))
    // Asked before the "not a Mushi fix" answer, and only when no cloud fix matched the branch.
    expect(handler).toMatch(/!cloudAttempt && \(isOpening \|\| payload\.action === 'edited'\)\s*\? await adoptOutsideFixPr\(db/)
    expect(handler.indexOf('adoptOutsideFixPr(db')).toBeLessThan(handler.indexOf('holdFoldedFromOpenPr(db, payload, foreign)'))
  })
})
