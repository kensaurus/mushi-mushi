/**
 * @vitest-environment jsdom
 *
 * What is live, what went out in it, did it work (DeployTimeline). Lead's walk of the mushi-mushi
 * console, 2026-12-10: Releases said "Your app is at 0.1.787" (a bug report five days old) while
 * commit 13856c5 was live, and listed none of the batch PRs that shipped.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, error: null as string | null, loading: false, paths: [] as Array<string | null> }))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    state.paths.push(path)
    return { data: state.data, loading: state.loading, error: state.error, isValidating: false, reload: vi.fn(), lastFetchedAt: null }
  },
}))

import { DeployTimeline, DEPLOYS_PATH, commitHref, useDeployTimeline, type DeployRow, type DeployTimelineData } from './DeployTimeline'
import { olderDeploysLabel } from '../../lib/deployTimeline'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SHA = '13856c5dced551d7e34428c88a8189b814414136'
const REPO = 'https://github.com/acme/app'

const row = (over: Partial<DeployRow> = {}): DeployRow => ({
  commit: SHA,
  at: '2026-12-10T01:26:18Z',
  ok: true,
  version: null,
  workflow: 'Deploy Admin Console',
  runUrl: null,
  prNumber: 1458,
  prUrl: `${REPO}/pull/1458`,
  fixes: [],
  moreFixes: 0,
  ...over,
})

const timeline = (over: Partial<DeployTimelineData> = {}): DeployTimelineData => ({
  live: { at: '2026-12-10T01:26:18Z', commit: SHA, version: null, source: 'github_deployment' },
  seenInApp: { version: '0.1.787', at: '2026-12-05T00:00:00Z', seenIn: 'report' },
  deploys: [row()],
  moreDeploys: 0,
  notLiveYet: [],
  repoUrl: REPO,
  windowDays: 30,
  unread: [],
  ...over,
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  state.data = null
  state.error = null
  state.loading = false
  state.paths = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render() {
  act(() => root.render(createElement(MemoryRouter, null, createElement(DeployTimeline, { data: state.data as DeployTimelineData | null, loading: state.loading, error: state.error }))))
}

function Reader({ enabled }: { enabled: boolean }) {
  useDeployTimeline(enabled)
  return null
}
const byTestId = (id: string) => host.querySelector(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(host.querySelectorAll(`[data-testid="${id}"]`))

describe('DeployTimeline', () => {
  // 2026-12-29: one deploy read "1 hour ago" in the headline and "2 hours ago" in its row.
  it('says the age of a deploy rounded down, as the headline does', () => {
    const at = new Date(Date.now() - 100 * 60_000).toISOString()
    state.data = timeline({ live: { at, commit: SHA, version: null, source: 'github_deployment' }, deploys: [row({ at })] })
    render()
    const text = host.querySelector('[data-testid="release-deploy-row"]')?.textContent ?? ''
    expect(text).toContain('1 hour ago')
    expect(text).not.toContain('2 hours ago')
  })

  it('the page reads the stored deploy timeline once a project is picked', () => {
    act(() => root.render(createElement(Reader, { enabled: false })))
    act(() => root.render(createElement(Reader, { enabled: true })))
    expect(state.paths).toEqual([null, DEPLOYS_PATH])
  })

  it('says why when the read failed, never an empty timeline', () => {
    state.error = 'Could not load deploys'
    render()
    expect(host.textContent).toContain('Could not load deploys')
    expect(byTestId('release-deploys')).toBeNull()
  })

  it('says what is live from the deploy, with its PR; a report version apart, labelled', () => {
    state.data = timeline()
    render()
    const live = byTestId('release-live')!
    expect(live.textContent).toMatch(/OK\s*Commit 13856c5 is live, deployed .* from PR #1458\./)
    expect(live.querySelector(`a[href="${REPO}/commit/${SHA}"]`)).not.toBeNull()
    expect(byTestId('release-seen-in-app')!.textContent).toMatch(/^Version 0\.1\.787 seen in a bug report /)
    expect(host.textContent).not.toMatch(/Your app is at/)
  })

  it('each fix a deploy carried says Live or Confirmed and opens its report', () => {
    state.data = timeline({
      deploys: [
        row({
          fixes: [
            { reportId: 'r1', title: 'Badge overlaps the menu', state: 'live', prNumber: 1455, prUrl: null, at: '2026-12-10T01:26:18Z' },
            { reportId: 'r2', title: 'Export does nothing', state: 'confirmed', prNumber: null, prUrl: null, at: '2026-12-10T01:26:18Z' },
          ],
        }),
      ],
    })
    render()
    const fixes = all('release-deploy-fix')
    expect(fixes.map((f) => f.textContent)).toEqual(['LiveBadge overlaps the menu#1455', 'ConfirmedExport does nothing'])
    expect(fixes[0]!.querySelector('a[href="/reports/r1"]')).not.toBeNull()
    expect(fixes[0]!.querySelector(`a[href="${REPO}/pull/1455"]`)).not.toBeNull()
    expect(byTestId('release-deploy-row')!.textContent).toContain('2 fixes')
  })

  it('lists merged fixes no deploy carried yet, each opening its report', () => {
    state.data = timeline({ notLiveYet: [{ reportId: 'r9', title: 'Lost draft', state: 'merged', prNumber: 1460, prUrl: null, at: '2026-12-10T03:00:00Z' }] })
    render()
    const block = byTestId('release-not-live')!
    expect(block.textContent).toContain('Merged, not live yet (1)')
    expect(block.textContent).toContain('MergedLost draft#1460')
    expect(block.querySelector('a[href="/reports/r9"]')).not.toBeNull()
  })

  it('a failed deploy reads Needs you and links its run; it never counts as live', () => {
    state.data = timeline({ deploys: [row({ commit: 'dddddddddd', ok: false, prNumber: null, prUrl: null, runUrl: `${REPO}/actions/runs/80` }), row()] })
    render()
    const [failed] = all('release-deploy-row')
    expect(failed!.getAttribute('data-ok')).toBe('false')
    expect(failed!.textContent).toContain('Needs you')
    expect(failed!.querySelector(`a[href="${REPO}/actions/runs/80"]`)!.textContent).toBe('Deploy failed: open the run')
    expect(host.textContent).toContain('Deploys, last 30 days (2, 1 failed)')
  })

  it('shows six deploys, then the rest on request', () => {
    state.data = timeline({ deploys: Array.from({ length: 9 }, (_, i) => row({ commit: `${i}${'a'.repeat(39)}`, at: `2026-12-0${i + 1}T00:00:00Z` })) })
    render()
    expect(all('release-deploy-row')).toHaveLength(6)
    const more = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Show 3 older deploys'))!
    act(() => more.click())
    expect(all('release-deploy-row')).toHaveLength(9)
  })

  // Console walk r8 (2026-12-11, #9): "Deploys, last 30 days (139)", 6 rows and "Show 34 older deploys" = 40.
  it('says the list holds the newest 40 when the server counted more, and says the rest are not listed', () => {
    state.data = timeline({ deploys: Array.from({ length: 40 }, (_, i) => row({ commit: `${String(i).padStart(2, '0')}${'a'.repeat(38)}`, at: `2026-12-01T00:${String(59 - i).padStart(2, '0')}:00Z` })), moreDeploys: 99 })
    render()
    expect(host.textContent).toContain('Deploys, last 30 days (139)')
    const more = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('older deploys'))!
    expect(more.textContent).toBe('Show 34 older deploys (the newest 40 of 139 are listed)')
    act(() => more.click())
    expect(all('release-deploy-row')).toHaveLength(40)
    expect(byTestId('release-deploys-unlisted')!.textContent).toBe('99 older deploys are counted above but not listed.')
  })

  it('with no deploy, says so and what Mushi Mushi reads; with no repo, where to connect it', () => {
    state.data = timeline({ live: null, deploys: [], seenInApp: null, repoUrl: null })
    render()
    expect(byTestId('release-live')!.textContent).toContain('No deploy seen yet.')
    expect(host.textContent).toContain('Mushi Mushi reads GitHub deployments and deploy workflow runs on your main branch')
    expect(host.querySelector('a[href="/connect"]')).not.toBeNull()
  })

  it('an app with no live site: merged fixes are done, no deploy section, no "not live yet"', () => {
    state.data = timeline({ live: null, deploys: [], seenInApp: null, noLiveSite: true, merged: [{ reportId: 'r3', title: 'Lost draft', state: 'merged', prNumber: 12, prUrl: null, at: '2026-12-09T00:00:00Z' }] })
    render()
    expect(byTestId('release-live')!.textContent).toContain('This app has no live site, so a merged fix is done.')
    expect(byTestId('release-merged-no-site')!.textContent).toContain('MergedLost draft#12')
    expect(byTestId('release-not-live')).toBeNull()
    expect(host.textContent).not.toMatch(/Deploys, last|No deploy seen yet/)
  })

  it('names a read the server could not do', () => {
    state.data = timeline({ unread: ['failed deploy runs'] })
    render()
    expect(host.textContent).toContain('Could not read: failed deploy runs.')
  })

  it('links commits only when the repo is known', () => {
    expect(commitHref(REPO, SHA)).toBe(`${REPO}/commit/${SHA}`)
    expect(commitHref(null, SHA)).toBeNull()
  })
})

describe('olderDeploysLabel (console walk r8 #9)', () => {
  it('says how many of the total the list holds when the server counted more than it listed', () => {
    // The walk: 40 listed, 99 counted but not listed, 139 in all, 6 drawn first.
    expect(olderDeploysLabel(40, 99)).toBe('Show 34 older deploys (the newest 40 of 139 are listed)')
  })
  it('stays short when the list holds every deploy', () => {
    expect(olderDeploysLabel(9, 0)).toBe('Show 3 older deploys')
    expect(olderDeploysLabel(7, 0)).toBe('Show 1 older deploy')
  })
})
