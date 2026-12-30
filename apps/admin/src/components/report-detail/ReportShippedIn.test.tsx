/**
 * @vitest-environment jsdom
 *
 * The bug page links a fix that shipped in another PR (F1, 2026-12-04). Four
 * live reports whose fix PRs were folded into a batch were already marked
 * fixed by hand, and their pages offered no way to say which PR shipped
 * them. The form now shows on the report page whatever its status, and
 * "Shipped in PR #N" once linked.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportFixAttempt } from './types'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { ReportShippedIn } from './ReportShippedIn'
import { ToastProvider } from '../../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.apiFetch.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

function att(over: Partial<ReportFixAttempt> = {}): ReportFixAttempt {
  return {
    id: 'fa1',
    status: 'completed',
    agent: 'mcp',
    pr_url: 'https://github.com/o/r/pull/1307',
    pr_number: 1307,
    branch: null,
    commit_sha: null,
    files_changed: null,
    lines_changed: null,
    review_passed: null,
    check_run_status: null,
    check_run_conclusion: null,
    pr_state: 'closed',
    llm_model: null,
    failure_category: null,
    error: null,
    merged_at: null,
    started_at: null,
    completed_at: null,
    created_at: '2026-12-02T14:24:50Z',
    ...over,
  }
}

function render(attempts: ReportFixAttempt[], onLinked = vi.fn(), extra: { reportId?: string; foldMerged?: number | null } = {}) {
  act(() => {
    root.render(createElement(ToastProvider, null, createElement(ReportShippedIn, { attempts, onLinked, ...extra })))
  })
  return onLinked
}

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}

describe('ReportShippedIn (F1)', () => {
  it('a closed unmerged fix PR gets the "Shipped in PR #" form, and linking it reloads the page', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { shipped: { linked: true, release: { number: 1339, url: 'https://github.com/o/r/pull/1339' } } } })
    const onLinked = render([att()])
    const form = host.querySelector('[data-testid="report-shipped-in"]') as HTMLFormElement
    expect(form.textContent).toContain('PR #1307 closed without merging')
    const input = form.querySelector('input') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1339')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => form.requestSubmit())
    await flush()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/fixes/fa1/refresh-ci', { method: 'POST', body: JSON.stringify({ shippedIn: 1339 }) })
    expect(onLinked).toHaveBeenCalledTimes(1)
  })

  it('a refused link says why and does not reload', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { shipped: { linked: false, reason: 'not_merged' } } })
    const onLinked = render([att()])
    const form = host.querySelector('[data-testid="report-shipped-in"]') as HTMLFormElement
    const input = form.querySelector('input') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1350')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => form.requestSubmit())
    await flush()
    expect(document.body.textContent).toContain('That PR is not merged yet.')
    expect(onLinked).not.toHaveBeenCalled()
  })

  // R11 (2026-12-07): the batch merged without this fix's lines. The person answers here, once:
  // "It shipped" (the form) or "It didn't ship" (the bug leaves Fixing, so it is never asked again).
  it("a merged batch without the fix offers both answers; It didn't ship moves the bug out of Fixing", async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
    const onLinked = render([att()], vi.fn(), { reportId: 'r1', foldMerged: 1698 })
    const box = host.querySelector('[data-testid="report-fold-merged"]') as HTMLElement
    expect(box.textContent).toContain("Did #1698 ship this fix?What each answer does Yes marks the bug fixed. If it didn't ship, the bug goes back to Diagnosed.")
    // Its number is filled in, so "yes" is one press.
    expect(host.querySelector('[data-testid="report-shipped-in-link"]')!.textContent).toBe('Yes, #1698 shipped it')
    expect((host.querySelector('[data-testid="report-shipped-in"] input') as HTMLInputElement).value).toBe('1698')
    const no = host.querySelector('[data-testid="report-fold-not-shipped"]') as HTMLButtonElement
    expect(no.textContent).toBe("It didn't ship")
    act(() => no.click())
    await flush()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1', { method: 'PATCH', body: JSON.stringify({ status: 'classified' }) })
    expect(onLinked).toHaveBeenCalledTimes(1)
  })

  it('no question without a merged batch', () => {
    render([att()], vi.fn(), { reportId: 'r1', foldMerged: null })
    expect(host.querySelector('[data-testid="report-fold-merged"]')).toBeNull()
  })

  it('once linked the page says "Shipped in PR #N" with the link', () => {
    render([att({ pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z', merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' })])
    const link = host.querySelector('[data-testid="report-shipped-in-pr"]') as HTMLAnchorElement
    expect(link.textContent).toBe('Shipped in PR #1339 ↗')
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/1339')
    expect(host.querySelector('form')).toBeNull()
  })

  it('nothing to link: an open PR, a fix merged on its own PR, or no PR', () => {
    render([att({ pr_state: 'open' })])
    expect(host.innerHTML).toBe('')
    render([att({ pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z' })])
    expect(host.innerHTML).toBe('')
    render([att({ pr_url: null, pr_number: null, pr_state: null, status: 'failed' })])
    expect(host.innerHTML).toBe('')
    render([])
    expect(host.innerHTML).toBe('')
  })

  it('only the newest PR is linked: an older closed PR behind a newer open one is not', () => {
    render([att({ id: 'new', pr_state: 'open', pr_number: 1400, created_at: '2026-12-03T00:00:00Z' }), att()])
    expect(host.querySelector('form')).toBeNull()
    render([att({ id: 'new', pr_url: null, pr_number: null, pr_state: null, status: 'failed', created_at: '2026-12-03T00:00:00Z' }), att()])
    expect((host.querySelector('form') as HTMLFormElement).textContent).toContain('PR #1307')
  })
})

it('the bug page renders it for every report, not only an open PR', () => {
  const page = readFileSync(resolve(__dirname, '../../pages/ReportDetailPage.tsx'), 'utf8')
  expect(page).toMatch(/<ReportShippedIn attempts=\{report\.fix_attempts\} onLinked=\{onReload\} reportId=\{report\.id\} foldMerged=\{foldMergedOf\(report\)\} \/>/)
})
