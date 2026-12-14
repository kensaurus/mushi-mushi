/**
 * The two brakes on automatic fixes (_shared/autofix-brakes.ts): too many
 * Mushi fix PRs already waiting for review, and a red default branch.
 * fix-worker reads the rows and calls these pure functions.
 */
import { describe, expect, it } from 'vitest'
import {
  BASE_RED_MAX_AGE_DAYS,
  BASE_RED_MIN_FAILURES,
  BASE_RED_WINDOW,
  countOpenFixPrs,
  decideBaseBranchRed,
  decideOpenPrCap,
  DEFAULT_AUTOFIX_MAX_OPEN_PRS,
  isOpenFixPr,
  prTriggeredWorkflowPaths,
  redWorkflows,
  type CiRunRow,
  type RedBranchOptions,
} from '../../supabase/functions/_shared/autofix-brakes.ts'
import { validateSpendLimit } from '../../supabase/functions/_shared/autofix-budget.ts'

const pr = (n: number, over: Record<string, unknown> = {}) => ({
  pr_url: `https://github.com/acme/app/pull/${n}`,
  pr_number: n,
  pr_state: 'open',
  merged_at: null,
  status: 'completed',
  ...over,
})

describe('open fix PRs', () => {
  it('counts open and draft PRs, and completed attempts whose PR state is not read yet', () => {
    expect(isOpenFixPr(pr(1))).toBe(true)
    expect(isOpenFixPr(pr(2, { pr_state: 'draft' }))).toBe(true)
    expect(isOpenFixPr(pr(3, { pr_state: null }))).toBe(true)
  })

  it('does not count merged, closed or PR-less attempts', () => {
    expect(isOpenFixPr(pr(1, { pr_state: 'merged' }))).toBe(false)
    expect(isOpenFixPr(pr(2, { merged_at: '2026-11-29T00:00:00Z' }))).toBe(false)
    expect(isOpenFixPr(pr(3, { pr_state: 'closed' }))).toBe(false)
    expect(isOpenFixPr(pr(4, { pr_url: null }))).toBe(false)
    // State unknown and the attempt never finished: no PR to wait on.
    expect(isOpenFixPr(pr(5, { pr_state: null, status: 'failed' }))).toBe(false)
  })

  it('still counts an open PR whose CI went red: it is still waiting for a person', () => {
    expect(isOpenFixPr(pr(1, { status: 'failed' }))).toBe(true)
  })

  it('counts a PR once even when several attempts (retries) point at it', () => {
    expect(countOpenFixPrs([pr(1), pr(1, { pr_url: 'https://github.com/acme/app/pull/1/' }), pr(2), pr(3, { pr_state: 'closed' })])).toBe(2)
  })
})

describe('decideOpenPrCap', () => {
  it('defaults to 5 when the setting column is missing', () => {
    expect(DEFAULT_AUTOFIX_MAX_OPEN_PRS).toBe(5)
    expect(decideOpenPrCap(4, undefined)).toEqual({ allowed: true })
    expect(decideOpenPrCap(5, undefined)).toMatchObject({ allowed: false, brake: 'open_pr_cap' })
  })

  it('stops at the cap, not one past it', () => {
    expect(decideOpenPrCap(2, 3)).toEqual({ allowed: true })
    const stop = decideOpenPrCap(3, 3)
    expect(stop.allowed).toBe(false)
    if (!stop.allowed) {
      expect(stop.reason).toMatch(/^Skipped: 3 Mushi Mushi fixes are waiting for review; review those first\./)
      expect(stop.reason).toContain('below 3 open')
    }
    expect(decideOpenPrCap(44, 5)).toMatchObject({ allowed: false })
  })

  it('says "1 fix is" for a cap of 1', () => {
    const stop = decideOpenPrCap(1, 1)
    expect(!stop.allowed && stop.reason).toMatch(/1 Mushi Mushi fix is waiting/)
  })

  it('null means the owner cleared the cap: never stops', () => {
    expect(decideOpenPrCap(500, null)).toEqual({ allowed: true })
  })

  it('the cap is a whole number setting from 1 to 1000, like the daily cap', () => {
    expect(validateSpendLimit('autofix_max_open_prs', 5)).toEqual({ ok: true, value: 5 })
    expect(validateSpendLimit('autofix_max_open_prs', null)).toEqual({ ok: true, value: null })
    expect(validateSpendLimit('autofix_max_open_prs', 2.5).ok).toBe(false)
    expect(validateSpendLimit('autofix_max_open_prs', 0).ok).toBe(false)
    expect(validateSpendLimit('autofix_max_open_prs', 1001).ok).toBe(false)
  })
})

/** A fixed clock: the newest fixture run finished an hour before it. */
const NOW = new Date(Date.UTC(2026, 10, 29, 13))
const HOUR = 3_600_000

/** `pattern` newest first: 'F' failed, 'S' passed, 'C' cancelled. One run an hour, from NOW - 1 h back. */
function runs(pattern: string, over: Partial<CiRunRow> = {}, newestAgoMs = HOUR): CiRunRow[] {
  const conclusion = { F: 'failure', S: 'success', C: 'cancelled' } as const
  return [...pattern].map((ch, i) => ({
    repo: 'acme/app',
    name: 'gate',
    event: 'push',
    head_branch: 'main',
    status: 'completed',
    conclusion: conclusion[ch as keyof typeof conclusion],
    completed_at: new Date(NOW.getTime() - newestAgoMs - i * HOUR).toISOString(),
    ...over,
  }))
}

const red = (r: CiRunRow[], branch: string, opts: RedBranchOptions = {}) => decideBaseBranchRed(r, branch, { now: NOW, ...opts })

describe('decideBaseBranchRed', () => {
  it('uses a 7-of-10 window over the last 7 days', () => {
    expect(BASE_RED_WINDOW).toBe(10)
    expect(BASE_RED_MIN_FAILURES).toBe(7)
    expect(BASE_RED_MAX_AGE_DAYS).toBe(7)
  })

  it('ignores runs older than 7 days: a stopped CI collector does not pause auto-fix for weeks', () => {
    const DAY = 24 * HOUR
    expect(red(runs('FFFFFFFFFF', {}, 8 * DAY), 'main')).toEqual({ allowed: true })
    expect(red(runs('FFFFFFFFFF', {}, 5 * DAY), 'main')).toMatchObject({ allowed: false })
  })

  it('when the workflow files are known, only workflows that run on PRs count', () => {
    const paths = prTriggeredWorkflowPaths({
      '.github/workflows/ci.yml': 'on:\n  push:\n    branches: [main]\n  pull_request:\n',
      '.github/workflows/deploy.yml': 'on:\n  push:\n    branches: [main]\n',
      '.github/workflows/merge.yml': 'on: [merge_group]\n',
    })
    expect(paths).toEqual(new Set(['.github/workflows/ci.yml', '.github/workflows/merge.yml']))
    const deploy = runs('FFFFFFFFFF', { name: 'Deploy', workflow_path: '.github/workflows/deploy.yml' })
    const ci = runs('SSSSSSSSSS', { name: 'CI', workflow_path: '.github/workflows/ci.yml' })
    // A red deploy cannot hold a fix PR.
    expect(red([...deploy, ...ci], 'main', { prWorkflowPaths: paths })).toEqual({ allowed: true })
    // Without the files, every workflow counts.
    expect(red([...deploy, ...ci], 'main', { prWorkflowPaths: null })).toMatchObject({ allowed: false })
    // A red PR workflow pauses; GitHub's `@ref` suffix on the path is ignored.
    const redCi = runs('FFFFFFFFFF', { name: 'CI', workflow_path: '.github/workflows/ci.yml@refs/heads/main' })
    const v = red(redCi, 'main', { prWorkflowPaths: paths })
    expect(!v.allowed && v.reason).toContain("'CI'")
  })

  it('reads no workflow files as unknown', () => {
    expect(prTriggeredWorkflowPaths(null)).toBeNull()
    expect(prTriggeredWorkflowPaths({})).toBeNull()
    expect(prTriggeredWorkflowPaths('not an object')).toBeNull()
  })

  it('pauses when 7 of the last 10 runs on main failed, naming the check and branch', () => {
    const v = red(runs('FFSFFSFFSF'), 'main')
    expect(v).toMatchObject({ allowed: false, brake: 'base_branch_red' })
    if (!v.allowed) {
      expect(v.reason).toBe("Skipped: Your 'gate' check is failing on main (7 of the last 10 runs). Fixes cannot go green until it does.")
    }
  })

  it('does not pause at 6 of 10', () => {
    expect(red(runs('FFSFFSFSSF'), 'main')).toEqual({ allowed: true })
  })

  it('looks only at the newest 10 runs', () => {
    // Old red history, then ten mostly green runs.
    expect(red(runs('FSSSSSSSSS' + 'FFFFFFFFFF'), 'main')).toEqual({ allowed: true })
  })

  it('does not pause once the newest run passed again', () => {
    expect(red(runs('SFFFFFFFFF'), 'main')).toEqual({ allowed: true })
  })

  it('leaves cancelled runs out: concurrency cancels them, they say nothing about the code', () => {
    // 7 failures among 10 decided runs, with cancelled runs in between.
    expect(red(runs('FCFCFSCFFSFCSF'), 'main')).toMatchObject({ allowed: false })
    // All cancelled: no data, no pause.
    expect(red(runs('CCCCCCCCCC'), 'main')).toEqual({ allowed: true })
  })

  it('never blocks with no CI data, or fewer runs than the failure threshold', () => {
    expect(red([], 'main')).toEqual({ allowed: true })
    expect(red(runs('FFFFFF'), 'main')).toEqual({ allowed: true })
  })

  it('ignores other branches, pull requests and scheduled runs', () => {
    expect(red(runs('FFFFFFFFFF', { head_branch: 'feature/x' }), 'main')).toEqual({ allowed: true })
    expect(red(runs('FFFFFFFFFF', { event: 'pull_request' }), 'main')).toEqual({ allowed: true })
    expect(red(runs('FFFFFFFFFF', { event: 'schedule' }), 'main')).toEqual({ allowed: true })
    // The project's default branch is what counts, whatever its name.
    expect(red(runs('FFFFFFFFFF', { head_branch: 'master' }), 'master')).toMatchObject({ allowed: false })
    // Webhook rows may carry no event or branch: they count.
    expect(red(runs('FFFFFFFFFF', { event: null, head_branch: null }), 'main')).toMatchObject({ allowed: false })
  })

  it('keeps workflows apart: a green CI is not dragged red by a failing deploy, and vice versa', () => {
    const ci = runs('SSSSSSSSSS', { name: 'CI' })
    const deploy = runs('FFFFFFFFFF', { name: 'Deploy' })
    expect(redWorkflows([...ci, ...deploy], 'main', { now: NOW })).toEqual([{ workflow: 'Deploy', failed: 10, counted: 10 }])
    // Pooled with a green Lint workflow, gate would read 7 of 20 and pass; apart, it is red.
    const mixedGate = runs('FFFFFFFSSS', { name: 'gate' })
    const v = red([...mixedGate, ...runs('SSSSSSSSSS', { name: 'Lint' })], 'main')
    expect(!v.allowed && v.reason).toContain("'gate'")
  })

  it('counts timed-out and startup failures as failed', () => {
    const r = runs('FFFFFFFSSS')
    r[1]!.conclusion = 'timed_out'
    r[2]!.conclusion = 'startup_failure'
    expect(red(r, 'main')).toMatchObject({ allowed: false })
  })

  it('falls back to the workflow path when a run has no name', () => {
    const v = red(runs('FFFFFFFFFF', { name: null, workflow_path: '.github/workflows/ci.yml' }), 'main')
    expect(!v.allowed && v.reason).toContain("'.github/workflows/ci.yml'")
  })
})
