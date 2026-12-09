/**
 * @vitest-environment jsdom
 *
 * Owner's live walk 2026-12-09:
 *   F27 — a report on an app with no fix destination had no way to close it; the header's ⋯ held
 *         only "Delete report". The ⋯ now offers every close, with no fix destination needed.
 *   F1  — "Happened once, not reproducible" closes as not_reproducible, with an optional note.
 *   F14 — "Accept the risk" only on a security finding: a reason is required and the day to look
 *         again goes with it (accepted_until).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ canManage: true as boolean | null, fetch: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('../../lib/useOrgCanManage', () => ({ useActiveProjectCanManage: () => ({ canManage: m.canManage }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: m.fetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: m.success, error: m.error }) }))
import { DeleteReportMenu } from './DeleteReportMenu'
import { reportCloseKinds, reportClosePatch } from './ReportCloseDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('reportCloseKinds and reportClosePatch', () => {
  it('offers every close on an open report, Accept the risk only on a security finding, none once closed', () => {
    expect(reportCloseKinds({ status: 'classified', source: 'widget' })).toEqual(['fixed', 'not_reproducible', 'not_a_bug'])
    expect(reportCloseKinds({ status: 'new', source: 'security_advisory' })).toEqual(['fixed', 'not_reproducible', 'accepted_risk', 'not_a_bug'])
    expect(reportCloseKinds({ status: 'fixing', source: 'security_check' })).toContain('accepted_risk')
    for (const status of ['dismissed', 'fixed', 'verified']) expect(reportCloseKinds({ status, source: 'widget' })).toEqual([])
  })

  it('sends the reason the server knows, with the note and the day', () => {
    const none = { note: '', fixedHow: '', until: null }
    expect(reportClosePatch('fixed', { ...none, fixedHow: ' abc123 ' })).toEqual({ status: 'fixed', fixed_how: 'abc123' })
    expect(reportClosePatch('not_a_bug', none)).toEqual({ status: 'dismissed', closed_reason: 'working_as_intended' })
    expect(reportClosePatch('not_reproducible', { ...none, note: 'Once, on a train' })).toEqual({ status: 'dismissed', closed_reason: 'not_reproducible', closed_note: 'Once, on a train' })
    expect(reportClosePatch('accepted_risk', { ...none, note: 'No patched version', until: '2027-03-09' })).toEqual({
      status: 'dismissed',
      closed_reason: 'accepted_risk',
      closed_note: 'No patched version',
      accepted_until: '2027-03-09',
    })
  })
})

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

const onClosed = vi.fn()
const show = (source: string | null, status = 'classified') =>
  act(async () =>
    root.render(createElement(MemoryRouter, null, createElement(DeleteReportMenu, { reportId: 'r1', close: { status, source, onClosed } }))),
  )
const openMenu = () => act(async () => (document.querySelector('[data-testid="report-more-actions"]') as HTMLButtonElement).click())
const item = (id: string) => document.querySelector(`[data-testid="report-close-${id}"]`) as HTMLButtonElement | null
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

describe('the header ⋯ menu closes a report (F27)', () => {
  it('offers the closes before Delete, with no fix destination involved', async () => {
    await show('widget')
    await openMenu()
    expect(item('fixed')).not.toBeNull()
    expect(item('not_reproducible')?.textContent).toContain('Happened once, not reproducible')
    expect(item('not_a_bug')).not.toBeNull()
    expect(item('accepted_risk')).toBeNull()
    expect(document.querySelector('[data-testid="report-delete"]')).not.toBeNull()
  })

  it('a closed report keeps only Delete', async () => {
    await show('widget', 'dismissed')
    await openMenu()
    expect(item('fixed')).toBeNull()
    expect(document.querySelector('[data-testid="report-delete"]')).not.toBeNull()
  })

  it('no menu for a member or viewer: the roles stay as they were', async () => {
    m.canManage = false
    await show('widget')
    expect(document.querySelector('[data-testid="report-more-actions"]')).toBeNull()
  })

  it('Accept the risk needs a reason, sends the day, then reads the report again', async () => {
    m.fetch.mockResolvedValueOnce({ ok: true, data: {} })
    await show('security_advisory')
    await openMenu()
    await act(async () => item('accepted_risk')!.click())
    const confirm = button('Accept the risk') as HTMLButtonElement
    expect(document.body.textContent).toContain('does not reopen it on that day by itself')
    expect(confirm.disabled).toBe(true)
    const why = document.querySelector('[data-testid="report-close-accept-why"]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(why, 'No patched version yet')
      why.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect((button('Accept the risk') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => (button('Accept the risk') as HTMLButtonElement).click())
    expect(m.fetch).toHaveBeenCalledTimes(1)
    const [path, init] = m.fetch.mock.calls[0]!
    expect(path).toBe('/v1/admin/reports/r1')
    const body = JSON.parse((init as { body: string }).body)
    expect(body).toMatchObject({ status: 'dismissed', closed_reason: 'accepted_risk', closed_note: 'No patched version yet' })
    expect(body.accepted_until).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(onClosed).toHaveBeenCalledTimes(1)
  })

  it('a refusal stays in the dialog and says why (ADR 0131 N3)', async () => {
    m.fetch.mockResolvedValueOnce({ ok: false, error: { message: 'Only a project owner or admin can change this.' } })
    await show('widget')
    await openMenu()
    await act(async () => item('not_reproducible')!.click())
    await act(async () => (button('Close it') as HTMLButtonElement).click())
    expect(document.querySelector('[data-testid="report-close-refusal"]')?.textContent).toContain('Only a project owner or admin')
    expect(onClosed).not.toHaveBeenCalled()
  })
})
