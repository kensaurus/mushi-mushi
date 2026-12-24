/**
 * @vitest-environment jsdom
 *
 * ADR 0131 N3/N4, live walk 2026-12-08: the yen-yen Fixes queue showed 7 separate "Fix failed" rows,
 * each offering Try again, for one failing knip-all in the repo's own pre-push hook. The queue now
 * says the cause once.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RepoCheckBlockNote } from './RepoCheckBlockNote'
import { repoCheckGroups } from '../../lib/repoCheckGroups'
import type { BugState } from '../../lib/bugState'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const failed = (id: string, repo_check?: BugState['repo_check']) => ({
  report_id: id,
  bug_state: { state: 'fix_failed', label: 'Fix failed', line: 'x', action: { kind: 'triage', label: 'See the failing check' }, fix_offered: true, repo_check } as BugState,
})

describe('repoCheckGroups', () => {
  it('groups rows by their checks, in any order, with the earliest refusal', () => {
    const groups = repoCheckGroups([
      failed('r1', { checks: ['knip-all'], others: 6, since: '2026-12-01T00:00:00Z' }),
      failed('r2', { checks: ['knip-all'], others: 6, since: '2026-11-30T12:00:00Z' }),
      failed('r3', { checks: ['lint', 'test'], others: 1, since: '2026-11-27T05:57:56Z' }),
      failed('r4', { checks: ['test', 'lint'], others: 1, since: '2026-11-27T11:36:45Z' }),
      failed('r5'),
    ])
    expect(groups).toEqual([
      { key: 'knip-all', checks: ['knip-all'], reportIds: ['r1', 'r2'], stopped: 7, since: '2026-11-30T12:00:00Z' },
      { key: 'lint|test', checks: ['lint', 'test'], reportIds: ['r3', 'r4'], stopped: 2, since: '2026-11-27T05:57:56Z' },
    ])
  })

  it('no row with the evidence: no group', () => {
    expect(repoCheckGroups([failed('r1'), failed('r2')])).toEqual([])
  })
})

describe('RepoCheckBlockNote', () => {
  it('one line per check: the check, how many fixes it stopped, since when, and where to look', () => {
    // The console leaves the year out only for a day in this year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T09:00:00Z') })
    onTestFinished(() => { vi.useRealTimers() })
    const groups = repoCheckGroups([
      failed('r1', { checks: ['knip-all'], others: 6, since: '2026-11-30T12:00:00Z' }),
      failed('r2', { checks: ['knip-all'], others: 6, since: '2026-11-30T12:00:00Z' }),
    ])
    act(() => root.render(createElement(MemoryRouter, null, createElement(RepoCheckBlockNote, { groups, bugPath: (id: string) => `/reports/${id}` }))))
    const rows = host.querySelectorAll('[data-testid="repo-check-block-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain('knip-all')
    // One number for the cause: the evidence's 6 other bugs plus this one, not only the rows loaded here.
    expect(rows[0]!.textContent).toContain('7 fixes stopped')
    expect(rows[0]!.textContent).toMatch(/since 30 Nov or earlier/)
    expect(host.querySelector('[data-status-word]')?.getAttribute('data-status-word')).toBe('needs_you')
    expect(host.querySelector('[data-testid="repo-check-block-open"]')?.getAttribute('href')).toBe('/reports/r1')
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('renders nothing with no group', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(RepoCheckBlockNote, { groups: [], bugPath: () => '/' }))))
    expect(host.querySelector('[data-testid="repo-check-block"]')).toBeNull()
  })
})
