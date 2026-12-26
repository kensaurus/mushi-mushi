/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/TesterSubmissionsReviewPage.listing.test.tsx
 * PURPOSE: Round-2 sweep (2026-11-18): the review page says when the listing is not
 *          published, is named like the Bounties button that opens it, and the Accepted
 *          filter's empty line no longer tells you to "Publish your app".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listing: null as unknown, items: [] as unknown[] }))

vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { items: mocks.items, total: mocks.items.length } })) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.listing, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => createElement('header', null, createElement('h1', null, title), children as never),
}))
vi.mock('../components/report-detail/TesterSubmissionCard', () => ({ TesterStatusChip: () => null, GRADE_RULES: '', TesterSubmissionCard: ({ first }: { first?: boolean }) => createElement('i', { 'data-first': String(!!first) }) }))

import { TesterSubmissionsReviewPage } from './TesterSubmissionsReviewPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(TesterSubmissionsReviewPage)))
  })
}

describe('TesterSubmissionsReviewPage listing state', () => {
  it('says the listing is not published, once, and names the page like its button', async () => {
    mocks.listing = { visibility: 'draft' }
    await render()
    expect(host.querySelector('h1')?.textContent).toBe('Review submissions')
    expect(host.querySelector('[data-testid="tester-review-unpublished"]')?.textContent).toContain('not published')
    // Unpublished and empty: said once, with no tabs, no "0 submissions" chip and no second line.
    expect(host.textContent).not.toContain('once your listing is published')
    expect(host.textContent).not.toContain('0 submissions')
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Accepted')).toBe(false)
    expect(host.textContent).not.toContain('Publish your app')
  })

  it('stays quiet about publishing when the listing is live', async () => {
    mocks.listing = { visibility: 'public' }
    await render()
    expect(host.querySelector('[data-testid="tester-review-unpublished"]')).toBeNull()
    expect(host.textContent).toContain('Nothing to review')
  })

  it('puts the tester who has waited longest first, and only there the filled button', async () => {
    mocks.listing = { visibility: 'public' }
    const one = (id: string, hours: number) => ({ id, title: id, description: null, status: 'pending', severity: null, points_awarded: 0, tester_handle: null, app_name: null, reviewer_note: null, submitted_at: new Date(Date.now() - hours * 3_600_000).toISOString() })
    mocks.items = [one('new', 1), one('old', 90), one('middle', 30)]
    try {
      await render()
      const rows = [...host.querySelectorAll('[data-testid="tester-review-row"]')]
      expect(rows.map((r) => r.querySelector('h3')!.textContent)).toEqual(['old', 'middle', 'new'])
      expect(rows.map((r) => r.querySelector('[data-first]')?.getAttribute('data-first'))).toEqual(['true', 'false', 'false'])
      // 90 hours is 3.75 days: ages round, as RelativeTime does.
      expect(rows[0]!.textContent).toContain('Waits 4 days')
    } finally {
      mocks.items = []
    }
  })
})
