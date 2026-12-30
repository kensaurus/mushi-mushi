/**
 * FILE: apps/admin/src/components/portfolio/StorePanel.test.tsx
 * PURPOSE: A store review finding's "Copy fix prompt" is a labeled button
 *          with a desktop and phone hit target (ADR 0078), not an icon-only
 *          24px control — the same issue report 17fad45c found on RiskCheckPane
 *          (fix-review finding: this call site was missed in that fix).
 *
 * OVERVIEW:
 * - Renders one store review result with a finding that has a fix
 * - Asserts the finding shows visible "Copy fix prompt" text, sized for a
 *   finger, and copies that finding's message + fix
 *
 * DEPENDENCIES:
 * - StorePanel, react-dom/client, vitest; usePageData is mocked
 *
 * USAGE:
 * - vitest run src/components/portfolio/StorePanel.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StorePanel } from './StorePanel'

const STORE_STATUS = {
  checkedAt: '2026-12-01T00:00:00.000Z',
  status: 'fail',
  results: [
    { ruleId: 'listing_drift', state: 'finding', reason: 'The listing in the repo does not match what is live.', findings: 1 },
  ],
  checklist: null,
  findings: [
    {
      id: 'f1',
      severity: 'high',
      rule_id: 'listing_drift',
      message: 'The screenshots in the repo are out of date',
      suggested_fix: { fix: 'Re-run the screenshot capture and commit the new images.' },
    },
  ],
  note: '',
}

const extra = vi.hoisted(() => ({ stores: undefined as unknown }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { ...STORE_STATUS, stores: extra.stores }, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))
vi.mock('../../lib/supabase', () => ({
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
}))

let host: HTMLDivElement
let root: Root
let originalClipboard: Navigator['clipboard']
let originalActFlag: boolean | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  originalClipboard = navigator.clipboard
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
  originalActFlag = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.assign(navigator, { clipboard: originalClipboard })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActFlag
})

describe('StorePanel versions', () => {
  afterEach(() => { extra.stores = undefined })

  it('puts the version in each store above the review, and says when they could not be read', async () => {
    const show = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(StorePanel, { projectId: 'p1' }))))
    extra.stores = [{ store: 'app_store', status: 'read', readAt: new Date().toISOString(), reason: null, reviewKnown: true, live: { version: '2.0.0', state: 'released', rolloutPct: null }, next: null }]
    await show()
    const text = host.textContent ?? ''
    expect(text.indexOf('2.0.0')).toBeGreaterThan(-1)
    expect(text.indexOf('2.0.0')).toBeLessThan(text.indexOf('Store review'))
    extra.stores = null
    await show()
    expect(host.textContent).toContain('the versions could not be read')
    expect(host.textContent).not.toContain('Connect a store')
  })
})

describe('StorePanel finding copy control', () => {
  it('shows a labeled Copy fix prompt beside a finding, sized for a finger, and copies that finding', async () => {
    await act(async () => {
      root.render(createElement(StorePanel, { projectId: 'p1' }))
    })

    const copies = host.querySelectorAll<HTMLButtonElement>('[data-testid="copy-finding-prompt"]')
    expect(copies).toHaveLength(1)
    const copy = copies[0]!
    expect(copy.textContent).toBe('Copy fix prompt')
    expect(copy.getAttribute('aria-label')).toBeNull()
    expect(copy.className).toContain('min-h-8')
    expect(copy.className).toContain('max-sm:min-h-10')
    expect(copy.className).not.toMatch(/(?:^|\s)h-6(?:\s|$)/)
    expect(copy.className).not.toMatch(/(?:^|\s)w-6(?:\s|$)/)

    await act(async () => {
      copy.click()
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'The screenshots in the repo are out of date\n\nFix: Re-run the screenshot capture and commit the new images.',
    )
    expect(copy.textContent).toBe('Copied')
  })
})
