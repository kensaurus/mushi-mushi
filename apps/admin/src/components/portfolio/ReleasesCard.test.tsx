/**
 * @vitest-environment jsdom
 *
 * Releases across apps (2026-11-18): one table row per app, the stage as a status pill,
 * apps with work waiting first, a zero count faint, and "not checked" never read as live.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: state.data, loading: false, error: null, isValidating: false, reload: () => {} }),
}))

import { groupReleaseRows, releaseColumns, ReleasesCard, sortReleaseRows } from './ReleasesCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (name: string, stage: string, otaPending = 0, mergedNotBuilt = 0, live: { version: string; rolloutPct: number | null } | null = null) => ({
  projectId: name,
  name,
  mergedNotBuilt,
  builtNotSubmitted: null,
  inReview: null,
  live,
  otaPending,
  stage,
})

const iconFor = (id: string) => ({ project_id: id, project_name: id, project_slug: '' })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('sortReleaseRows', () => {
  it('puts work that needs you first and "not checked" last', () => {
    const sorted = sortReleaseRows([
      row('idle-app', 'idle'),
      row('unknown-app', 'unknown'),
      row('ota-small', 'ota_ready', 3),
      row('review-app', 'in_review'),
      row('ota-big', 'ota_ready', 40),
      row('build-app', 'waiting_for_build', 0, 2),
    ])
    expect(sorted.map((r) => r.name)).toEqual(['build-app', 'ota-big', 'ota-small', 'review-app', 'idle-app', 'unknown-app'])
  })
})

describe('ReleasesCard', () => {
  it('draws each app as a row with a status pill and faint zeros', async () => {
    state.data = {
      rows: [row('glot.it', 'ota_ready', 109, 0, { version: '1.105.0', rolloutPct: 100 }), row('kensaur.us', 'unknown')],
      batchSuggestion: { note: 'Only JS-only fixes are waiting: ship them as OTA now.' },
    }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    const rows = host.querySelectorAll('[data-testid="releases-table"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].getAttribute('data-stage')).toBe('ota_ready')
    expect(rows[0].querySelector('[data-testid="status-pill"]')?.textContent).toBe('OTA ready')
    expect(rows[0].textContent).toContain('1.105.0')
    expect(rows[1].querySelector('[data-testid="status-pill"]')?.getAttribute('data-status')).toBe('idle')
    expect(rows[1].textContent).toContain('not checked')
    expect(host.textContent).not.toContain('Native changes:')
    expect(host.querySelector('[data-testid="releases-batch"]')?.textContent).toContain('ship them as OTA now')
    // Not checked is not zero: its counts are hatched "—", and the columns say what they count.
    const cells = rows[1].querySelectorAll('td')
    expect(cells[3].textContent).toBe('—')
    expect(cells[3].className).toContain('ci-nodata')
    expect(host.querySelector('thead')?.textContent).toContain('OTA changes')
    // No checked app has a native change: the all-zero column is one line instead.
    expect(host.querySelector('thead')?.textContent).not.toContain('Native changes')
    expect(host.querySelector('[data-testid="releases-no-native"]')?.textContent).toContain('No native changes waiting')
  })

  it('keeps Native changes when an app has one, and drops Stage when every stage is a group row', async () => {
    expect(releaseColumns([row('a', 'waiting_for_build', 0, 2), row('b', 'idle')])).toEqual({ stage: true, native: true })
    // An unchecked app's count is not a native change.
    expect(releaseColumns([row('a', 'unknown', 0, 3), row('b', 'idle')]).native).toBe(false)
    const grouped = [row('a', 'in_review'), row('b', 'in_review'), row('c', 'idle'), row('d', 'idle')]
    expect(releaseColumns(grouped).stage).toBe(false)
    state.data = { rows: grouped, batchSuggestion: null }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    expect(host.querySelector('thead')?.textContent).not.toContain('Stage')
    const head = host.querySelector('[data-testid="releases-stage-in_review"] th')!
    expect(head.getAttribute('colspan')).toBe('3')
  })

  it('groups apps in one stage under one row ("In review · 3 apps") instead of repeating the pill', async () => {
    const rows = [row('a', 'in_review'), row('b', 'in_review'), row('c', 'in_review'), row('d', 'ota_ready', 5), row('e', 'idle')]
    expect(groupReleaseRows(rows).map((g) => [g.stage, g.rows.length])).toEqual([['ota_ready', 1], ['in_review', 3], ['idle', 1]])
    state.data = { rows, batchSuggestion: null }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    expect(host.querySelector('[data-testid="releases-stage-in_review"]')!.textContent).toBe('In review3 apps')
    expect(host.querySelectorAll('[data-testid^="releases-stage-"]')).toHaveLength(1)
    const reviewRows = host.querySelectorAll('tr[data-stage="in_review"]')
    expect(reviewRows).toHaveLength(3)
    expect([...reviewRows].every((r) => r.querySelector('[data-testid="status-pill"]') === null)).toBe(true)
    expect(host.querySelector('tr[data-stage="ota_ready"] [data-testid="status-pill"]')?.textContent).toBe('OTA ready')
  })

  // 2026-12-30: "Live" was the last website deploy and often read "unknown"; the store versions lead.
  it('leads with the version in each store, rollout included, and says how old "in review" is', async () => {
    const readAt = new Date(Date.now() - 2.2 * 86_400_000).toISOString()
    const line = (store: string, next: unknown) => ({ store, status: 'read', readAt, reason: null, reviewKnown: true, live: { version: '2.0.0', state: 'released', rolloutPct: null }, next })
    state.data = {
      rows: [
        { ...row('Sample app', 'in_review', 0, 0, { version: 'unknown', rolloutPct: 20 }), stageReadAt: readAt, stores: [line('app_store', { version: '2.1.0', state: 'in_review', rolloutPct: null }), line('google_play', { version: '2.1.0', state: 'rolling_out', rolloutPct: 20 })] },
        { ...row('Only a website', 'idle', 0, 0, { version: '9.9.9', rolloutPct: null }), stores: [] },
      ],
      batchSuggestion: null,
    }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    const stores = host.querySelector('[data-testid="store-versions"]')!
    expect(stores.textContent).toContain('Rolling out 20%')
    expect(stores.textContent).not.toContain('Only a website')
    const review = host.querySelector('[data-testid="releases-table"] tr[data-stage="in_review"]')!
    expect(review.textContent).toMatch(/In review.*read 2 days ago/)
    expect(review.textContent).not.toContain('unknown')
    expect(host.querySelector('thead')?.textContent).toContain('Website')
  })

  it('shows no store block when the server does not send one yet', async () => {
    state.data = { rows: [row('Sample app', 'idle')], batchSuggestion: null }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    expect(host.textContent).not.toContain('In the app stores')
    expect(host.textContent).not.toContain('Connect a store')
  })

  // Round 3 (2026-11-19): the header says "Not checked · 3 apps" once, the demo app is not listed,
  // and a phone gets stacked rows with the OTA count instead of a sideways-scrolling table.
  it('says "not checked" once for a group, hides the demo app, and stacks rows on a phone', async () => {
    state.data = {
      rows: [row('glot.it', 'ota_ready', 109, 0, { version: '1.105.0', rolloutPct: 100 }), row('solo-boss-cloud', 'unknown'), row('kensaur.us', 'unknown'), row('Mushi demo (sample data)', 'unknown')],
      batchSuggestion: null,
    }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(ReleasesCard, { orgId: 'org-1', iconFor }))))
    const table = host.querySelector('[data-testid="releases-table"]')!
    expect(table.textContent).not.toContain('Mushi demo')
    expect(host.querySelector('[data-testid="releases-stage-unknown"]')?.textContent).toContain('2 apps')
    const unknownRows = table.querySelectorAll('tbody tr[data-stage="unknown"]')
    expect(unknownRows).toHaveLength(2)
    for (const r of unknownRows) {
      expect(r.textContent).not.toContain('not checked')
      expect(r.querySelector('.ci-nodata')).toBeNull()
    }
    const stacked = host.querySelector('[data-testid="releases-stacked"]')!
    expect(stacked.textContent).toContain('OTA 109')
    expect(stacked.textContent).not.toContain('Mushi demo')
  })
})
