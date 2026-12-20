/**
 * @vitest-environment jsdom
 *
 * Deleting a report cannot be undone: only an owner or admin sees the menu, the dialog says what goes
 * and what stays, the confirm is disabled while the request runs, and the page goes back to the list.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ canManage: true as boolean | null, fetch: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn() }))
vi.mock('../../lib/useOrgCanManage', () => ({ useActiveProjectCanManage: () => ({ canManage: m.canManage }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: m.fetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: m.success, error: m.error, warn: m.warn }) }))
import { DeleteReportMenu } from './DeleteReportMenu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.clearAllMocks()
  m.canManage = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

const show = () =>
  act(async () =>
    root.render(
      createElement(MemoryRouter, { initialEntries: ['/reports/r1'] },
        createElement(Routes, null,
          createElement(Route, { path: '/reports/r1', element: createElement(DeleteReportMenu, { reportId: 'r1' }) }),
          createElement(Route, { path: '/reports', element: createElement('p', null, 'the list') }),
        ),
      ),
    ),
  )
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const click = (el: Element | undefined) => act(async () => (el as HTMLButtonElement).click())

describe('DeleteReportMenu', () => {
  it.each([false, null])('shows no menu when the role is %s', async (role) => {
    m.canManage = role
    await show()
    expect(document.querySelector('[data-testid="report-more-actions"]')).toBeNull()
  })

  it('asks first, says what goes and stays, then deletes and goes back to the list', async () => {
    let finish: (v: unknown) => void = () => {}
    m.fetch.mockReturnValueOnce(new Promise((r) => (finish = r)))
    await show()
    await click(document.querySelector('[data-testid="report-more-actions"]')!)
    await click(document.querySelector('[data-testid="report-delete"]')!)
    const text = document.body.textContent ?? ''
    expect(text).toContain('cannot be undone')
    expect(text).toContain('is not told')
    expect(text).toContain('A pull request on GitHub stays')
    await click(button('Delete report'))
    expect(m.fetch).toHaveBeenCalledWith('/v1/admin/reports/r1', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ confirm: true }) }))
    expect(button('Delete report')!.disabled).toBe(true)
    await act(async () => finish({ ok: true, data: { id: 'r1' } }))
    expect(m.success).toHaveBeenCalledWith('Deleted', 'The pull request on GitHub stays.')
    expect(document.body.textContent).toContain('the list')
  })

  it('says so when a trace still waits: deleted, but not complete', async () => {
    m.fetch.mockResolvedValueOnce({ ok: true, data: { id: 'r1', message: 'Deleted; 1 AI trace is still waiting to be deleted' } })
    await show()
    await click(document.querySelector('[data-testid="report-more-actions"]')!)
    await click(document.querySelector('[data-testid="report-delete"]')!)
    await click(button('Delete report'))
    expect(m.warn).toHaveBeenCalledWith('Deleted; 1 AI trace is still waiting to be deleted', expect.stringContaining('tries again every day'))
    expect(m.success).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('the list')
  })

  // 409 FIX_IN_PROGRESS: the reason stays in the open dialog (not a toast that disappears), and the
  // confirm still works, so the person can read it and try again.
  it('stays on the report and says why inside the dialog when the server refuses', async () => {
    m.fetch.mockResolvedValueOnce({ ok: false, error: { code: 'FIX_IN_PROGRESS', message: 'An agent is fixing this report.' } })
    await show()
    await click(document.querySelector('[data-testid="report-more-actions"]')!)
    await click(document.querySelector('[data-testid="report-delete"]')!)
    await click(button('Delete report'))
    const alert = document.querySelector('[role="alert"][data-testid="report-delete-refusal"]')
    expect(alert?.textContent).toBe('Not deleted: An agent is fixing this report.')
    expect(m.error).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('the list')
    expect(button('Delete report')!.disabled).toBe(false)
    m.fetch.mockResolvedValueOnce({ ok: true, data: { id: 'r1' } })
    await click(button('Delete report'))
    expect(m.fetch).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('the list')
  })
})
