/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/reports/ReportPreviewDrawer.test.tsx
 * PURPOSE: The preview drawer shows a whole report and asks for it with `seen=0`: it never shows the
 *          reporter's answer, so the team's "New reply" stays until somebody opens the bug itself.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))

import { ReportPreviewDrawer } from './ReportPreviewDrawer'

const REPORT_ID = 'c0e99783-a48f-43bf-9fd9-84708dec1a3c'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function renderDrawer() {
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(ReportPreviewDrawer, { previewId: REPORT_ID, activeProjectId: 'p1', onClose: () => {}, onDismiss: () => {}, onDispatchFix: () => {}, onOpen: () => {} }),
      ),
    )
  })
  // Let the fetch promise and the state updates after it settle.
  await act(async () => {
    await Promise.resolve()
  })
}

describe('ReportPreviewDrawer', () => {
  it('shows the bug, and its read does not count as seen', async () => {
    // The server's real shape: the report is flat in `data` (reports.ts
    // detail route). The old mock nested it under `report`, which hid that
    // the drawer always opened blank.
    apiFetch.mockResolvedValue({
      ok: true,
      data: {
        id: REPORT_ID,
        project_id: 'p1',
        summary: 'Checkout button does nothing',
        description: 'Tapping Pay does nothing',
        status: 'new',
        severity: 'high',
        category: 'bug',
        component: null,
        confidence: null,
        created_at: '2026-10-02T10:00:00Z',
      },
    })
    await renderDrawer()
    expect(document.body.textContent).toContain('Checkout button does nothing')
    // Where it stands: a new report is on the first of five steps.
    expect(document.body.querySelector('[data-testid="bug-way"] .sr-only')?.textContent).toContain('Status: Received, step 1 of 5')
    expect(apiFetch).toHaveBeenCalledWith(`/v1/admin/reports/${REPORT_ID}?seen=0`, expect.objectContaining({ cache: 'no-store' }))
  })

  it('shows the evidence in words, never the model\'s own confidence (ADR 0133)', async () => {
    apiFetch.mockResolvedValue({
      ok: true,
      data: {
        id: REPORT_ID, project_id: 'p1', summary: 'Total is NaN', description: 'The total shows NaN', status: 'classified',
        severity: 'high', category: 'bug', component: null, confidence: 0.97, created_at: '2026-10-02T10:00:00Z',
        source: 'widget', console_logs: [{ level: 'error', message: 'TypeError' }],
      },
    })
    await renderDrawer()
    expect(document.body.querySelector<HTMLElement>('[data-testid="bug-sure-steps"]')!.dataset.steps).toBe('2 of 4')
    expect(document.body.querySelector('[data-testid="bug-how-sure"]')!.textContent).toBe('Two kinds of evidence agree')
    // As a number of its own: the drawer slides in, and "translateX(13.4697%)" is not a confidence.
    expect(document.body.innerHTML).not.toMatch(/(?<![\d.])97\s?%/)
    expect(document.body.innerHTML).not.toContain('aria-valuenow="97"')
  })

  it('says why a bug could not be loaded', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { message: 'Report not found' } })
    await renderDrawer()
    expect(document.body.textContent).toContain('Report not found')
  })
})
