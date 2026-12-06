/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fixes/FixDetailPanel.test.tsx
 * PURPOSE: The expanded fix row, console QA group C.
 *   88  "Refresh from GitHub" never reported a failed CI sync: apiFetch
 *       returns { ok:false } instead of throwing, so the catch was dead.
 *   95  The receipt's "Open source report" was a raw <a href="/reports/…">
 *       that dropped the deployed base path (/mushi-mushi/admin/).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixAttempt } from './types'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }))
// Covered by FixGateChecklist.test.tsx; its own reads would share this apiFetch mock.
vi.mock('./FixGateChecklist', () => ({ FixGateChecklist: () => null }))
// Covered by FixQualityPanel.test.tsx (ADR 0102), for the same reason.
vi.mock('./FixQualityPanel', () => ({ FixQualityPanel: () => null }))
// Covered by FixExpectation.test.tsx (ADR 0124); its read and its view record would share this apiFetch mock.
vi.mock('./FixExpectation', () => ({ FixExpectation: () => null }))

import { FixDetailPanel } from './FixDetailPanel'
import { ToastProvider } from '../../lib/toast'

const FIX = {
  id: 'f1',
  report_id: 'r1',
  agent: 'cursor_cloud',
  status: 'completed',
  started_at: '2026-10-03T09:00:00Z',
  pr_url: 'https://github.com/o/r/pull/7',
  pr_number: 7,
} as FixAttempt

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.apiFetch.mockReset()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}

function render(fix: FixAttempt = FIX, onRefreshed?: () => void) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { basename: '/mushi-mushi/admin', initialEntries: ['/mushi-mushi/admin/fixes'] },
        createElement(
          ToastProvider,
          null,
          createElement(FixDetailPanel, { fix, timeline: [], traceUrl: null, onRetry: async () => {}, onRefreshed }),
        ),
      ),
    )
  })
}

describe('FixDetailPanel', () => {
  it('QA 88: says when the CI sync failed', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'CI_SYNC_FAILED', message: 'ci-sync 401' } })
    render()
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Refresh from GitHub')
    act(() => btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    expect(document.body.textContent).toContain("Couldn't read CI from GitHub")
  })

  it('QA 88: confirms a sync with the CI state it read', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { check_run_conclusion: 'success' } })
    render()
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Refresh from GitHub')
    act(() => btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    expect(document.body.textContent).toContain('Synced with GitHub')
  })

  it('QA 95: the receipt link keeps the console base path', () => {
    render()
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Open source report')
    expect(link?.getAttribute('href')).toBe('/mushi-mushi/admin/reports/r1')
  })
})

describe('a fix that shipped in another PR (F1)', () => {
  const CLOSED = { ...FIX, pr_state: 'closed', merged_at: null } as FixAttempt

  it('offers "Shipped in PR #" on a closed fix whatever its report says, and links it', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { shipped: { linked: true, release: { number: 1339, url: 'https://github.com/o/r/pull/1339' } } } })
    const onRefreshed = vi.fn()
    for (const report_status of ['fixed', 'fixing', 'triaged']) {
      render({ ...CLOSED, report_status, report_fix_state: report_status === 'fixed' ? 'resolved' : 'failed' } as FixAttempt, onRefreshed)
      const form = document.querySelector('[data-testid="fix-shipped-in"]')
      expect(form, report_status).not.toBeNull()
      expect(form!.textContent).toContain('PR #7 closed without merging')
    }
    const input = document.querySelector('[data-testid="fix-shipped-in"] input') as HTMLInputElement
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, '#1339')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => (document.querySelector('[data-testid="fix-shipped-in"]') as HTMLFormElement).requestSubmit())
    await flush()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/fixes/f1/refresh-ci', { method: 'POST', body: JSON.stringify({ shippedIn: 1339 }) })
    expect(document.body.textContent).toContain('Linked: shipped in #1339')
    expect(onRefreshed).toHaveBeenCalled()
  })

  it('once linked it says "Shipped in PR #N" with the link, and offers no form', () => {
    render({ ...FIX, pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z', merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' } as FixAttempt)
    const link = document.querySelector('[data-testid="fix-shipped-in-pr"]') as HTMLAnchorElement
    expect(link.textContent).toBe('Shipped in PR #1339 ↗')
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/1339')
    expect(document.querySelector('[data-testid="fix-shipped-in"]')).toBeNull()
  })

  it('a link recorded while the PR still reads closed offers no second form', () => {
    render({ ...CLOSED, merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' } as FixAttempt)
    expect(document.querySelector('[data-testid="fix-shipped-in"]')).toBeNull()
    expect(document.querySelector('[data-testid="fix-shipped-in-pr"]')).not.toBeNull()
  })
})
