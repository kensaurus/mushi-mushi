/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/ciFailingCount.test.tsx
 * PURPOSE: ADR 0131 N4, one number from one source: every place that shows
 *          "fix PRs failing CI" shows lib/ciFailingCount.ts's value for the
 *          same input — the Repo status line, its tile, the Repo banner, the
 *          sidebar badge and the Fixing section rollup.
 * REGRESSION: the Repo tile counted every listed PR (6) beside a sentence that
 *          counted fix PRs (2); the Fixes guide's CI stage said "3 failing" for
 *          PRs whose CI was still running (open minus passing); the client
 *          bucket rule counted a draft and a stopped test machine as failing
 *          while the server did not.
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { ciFailingCount, ciFailingFromRows } from './ciFailingCount'
import { failingCiTitle } from './countDefinitions'
import { EMPTY_NAV_STAT_SLICES, doSectionAttention, repoStatsNavBadge } from './extendedNavMeta'
import { fixesStageOverlay } from './guideLiveOverlay'
import { EMPTY_REPO_STATS, type RepoStats } from '../components/repo/RepoStatsTypes'
import { RepoSnapshotStrip, failingTile, repoSentence } from '../components/repo/RepoSnapshotStrip'
import { RepoStatusBanner } from '../components/repo/RepoStatusBanner'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STATS: RepoStats = {
  ...EMPTY_REPO_STATS,
  hasAnyProject: true,
  hasRepo: true,
  hasGithubApp: true,
  prOpen: 5,
  ciPassing: 1,
  ciFailed: 3,
  topPriority: 'ci_failing',
  topPriorityLabel: '3 open PRs have failing CI — review before merging.',
  topPriorityTo: '/repo?tab=branches&status=ci_failed',
}

function renderText(el: ReturnType<typeof createElement>): string {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(MemoryRouter, null, el)))
  const text = host.textContent ?? ''
  act(() => root.unmount())
  return text
}

describe('ciFailingCount: one number, one source (ADR 0131 N4)', () => {
  it('reads the server count, and 0 before it loads', () => {
    expect(ciFailingCount(STATS)).toBe(3)
    expect(ciFailingCount(null)).toBe(0)
    expect(ciFailingCount({ ciFailed: Number.NaN })).toBe(0)
  })

  it('every Repo surface and the sidebar show the selector value for the same stats', () => {
    const n = ciFailingCount(STATS)
    expect(failingTile(STATS).value).toBe(n)
    expect(repoSentence(STATS)).toContain(failingCiTitle(n))
    expect(repoStatsNavBadge(STATS)).toMatchObject({ count: n, label: failingCiTitle(n) })
    expect(doSectionAttention({ ...EMPTY_NAV_STAT_SLICES, repo: STATS })?.count).toBe(n)

    const banner = renderText(createElement(RepoStatusBanner, { stats: STATS }))
    expect(banner).toContain(failingCiTitle(n))

    const strip = renderText(createElement(RepoSnapshotStrip, { stats: STATS, statsFetchedAt: null, readyToMerge: 2 }))
    expect(strip).toContain(failingCiTitle(n))
    expect(strip).toContain('Fix PRs failing CI')
  })

  it('the Fixes guide says the failing count, never open minus passing', () => {
    const rows = [
      { pr_url: 'u1', check_run_conclusion: 'failure' },
      { pr_url: 'u2', check_run_conclusion: 'success' },
      { pr_url: 'u3', check_run_conclusion: 'success' },
      { pr_url: 'u4', check_run_conclusion: null },
      { pr_url: 'u5', check_run_conclusion: null },
    ]
    const ci = fixesStageOverlay('ci', {
      failed: 0,
      inProgress: 0,
      prsOpen: 5,
      prsCiPassing: 2,
      prsCiFailed: ciFailingFromRows(rows),
      topPriority: 'waiting',
      topPriorityLabel: null,
      topPriorityTo: null,
    })
    expect(ci.metric).toBe('1 failing')
    // Nothing failing, two still running: green, not "3 failing".
    expect(fixesStageOverlay('ci', { failed: 0, inProgress: 0, prsOpen: 5, prsCiPassing: 3, prsCiFailed: 0, topPriority: 'waiting', topPriorityLabel: null, topPriorityTo: null }))
      .toMatchObject({ posture: 'ok', metric: '3 green' })
  })

  it('a row without a server bucket follows the server rule: a draft or a stopped test machine is not failing', () => {
    expect(ciFailingFromRows([{ pr_url: 'u', pr_state: 'draft', check_run_conclusion: 'failure' }])).toBe(0)
    expect(ciFailingFromRows([{ pr_url: 'u', check_run_conclusion: 'failure', ci_infra: { infra: true } }])).toBe(0)
    expect(ciFailingFromRows([{ pr_url: 'u', check_run_conclusion: 'failure', ci_infra: { infra: false } }])).toBe(1)
    expect(ciFailingFromRows([{ bucket: 'ci_failed' }, { bucket: 'open' }])).toBe(1)
  })
})
