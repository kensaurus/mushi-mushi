/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/reports/DismissReportDialog.test.tsx
 * PURPOSE: The /reports row "Dismiss" asks first and sends nothing until the
 *          user confirms (2026-10-04 console audit, group B #18).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch, toast } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { DismissReportDialog } from './DismissReportDialog'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockReset()
  toast.success.mockReset()
  toast.error.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
}

async function render(
  report: { id: string; source?: string | null } = { id: 'r1' },
  onClose = vi.fn(),
  onDismissed = vi.fn(),
) {
  await act(async () => {
    root.render(createElement(DismissReportDialog, { report, onClose, onDismissed }))
  })
  return { onClose, onDismissed }
}

function reasonValues(): string[] {
  const select = document.body.querySelector('select') as HTMLSelectElement
  return Array.from(select.options).map((o) => o.value)
}

describe('DismissReportDialog', () => {
  // Since 2026-12-04 the dialog reads the report to name a running fix; it still changes nothing before confirm.
  const patches = () => apiFetch.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH')

  it('explains the reporter is told and changes nothing before confirm', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render()
    expect(document.body.textContent).toContain('The reporter gets the message below, and it cannot be taken back.')
    // P1-E (2026-12-09): the line the reporter reads, prefilled and editable.
    expect(document.body.textContent).toContain('What the reporter reads')
    expect((document.body.querySelector('[data-testid="reporter-line"]') as HTMLInputElement).value).toBe('Closed.')
    expect(patches()).toEqual([])
  })

  it('names a fix running on the report, and its button says dismissing stops it', async () => {
    apiFetch.mockImplementation(async (_path: string, init?: { method?: string }) =>
      init?.method === 'PATCH' ? { ok: true, data: null } : { ok: true, data: { active_run: { lane: 'app-lane', started_at: '2026-12-04T00:00:00Z' } } },
    )
    await render()
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1?seen=0')
    expect(document.body.querySelector('[data-testid="dismiss-running-fix"]')?.textContent).toBe(
      'A fix is running on the app-lane worker right now. Closing stops it.',
    )
    expect(button('Dismiss and stop the fix')).toBeDefined()
    expect(button('Dismiss')).toBeUndefined()
  })

  it('with nothing running, the button stays "Dismiss" and no line shows', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: { active_run: null } })
    await render()
    expect(document.body.querySelector('[data-testid="dismiss-running-fix"]')).toBeNull()
    expect(button('Dismiss')).toBeDefined()
  })

  // 2026-10-09: the row × closed with no reason; only the report page could give one.
  it('sends the reason picked in the dialog and shows the reporter message', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render()
    const select = document.body.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'not_reproducible'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    // The prefilled line follows the reason while nobody edited it.
    expect((document.body.querySelector('[data-testid="reporter-line"]') as HTMLInputElement).value).toBe("We couldn't reproduce it. Reply if it happens again.")
    await act(async () => button('Dismiss')?.click())
    expect(apiFetch).toHaveBeenCalledWith(
      '/v1/admin/reports/r1',
      expect.objectContaining({ body: JSON.stringify({ status: 'dismissed', closed_reason: 'not_reproducible' }) }),
    )
  })

  // P1-E (2026-12-09): a user's report never closes in silence.
  it('sends an edited line as written, or why the reporter is not told', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render()
    const set = (el: HTMLInputElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => set(document.body.querySelector('[data-testid="reporter-line"]') as HTMLInputElement, 'Fixed on our side, nothing to change in the app.'))
    await act(async () => (document.body.querySelector('[data-testid="reporter-dont-tell"]') as HTMLInputElement).click())
    expect((button('Dismiss') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => set(document.body.querySelector('[data-testid="reporter-silent-why"]') as HTMLInputElement, 'Our own test'))
    expect((button('Dismiss') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => button('Dismiss')?.click())
    expect(patches()[0]![1]).toMatchObject({ body: JSON.stringify({ status: 'dismissed', reporter_silent_why: 'Our own test' }) })
  })

  // Live walk 2026-12-05: saying why took a second step, a separate team note after the close.
  it('"Anything to add?" goes with the close as closed_note, and says the reporter does not see it', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render()
    const field = document.body.querySelector('[data-testid="close-note"]') as HTMLInputElement
    expect(field).not.toBeNull()
    expect(document.body.textContent).toContain('Kept as a team note on the report. The reporter does not see it.')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, '  covered by the redesign  ')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Dismiss')?.click())
    expect(apiFetch).toHaveBeenCalledWith(
      '/v1/admin/reports/r1',
      expect.objectContaining({ body: JSON.stringify({ status: 'dismissed', closed_note: 'covered by the redesign' }) }),
    )
  })

  // G6 (2026-12-06): only the report page offered "Same as another report"; a duplicate seen in the
  // list had to be opened first. The row's dialog offers it, closing only with the other report named.
  it('"Same as another report" closes with the other report named, and not before', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render()
    expect(reasonValues()).toContain('duplicate')
    const select = document.body.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'duplicate'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button('Dismiss')!.disabled).toBe(true)
    const field = document.body.querySelector('[data-testid="close-same-as-row"]') as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(field, 'not-a-report')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('That is not a report link or id.')
    expect(button('Dismiss')!.disabled).toBe(true)
    await act(async () => {
      set.call(field, 'https://mushi.example/reports/93702B44-1111-4222-8333-444455556666?project=p')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(button('Dismiss')!.disabled).toBe(false)
    await act(async () => button('Dismiss')?.click())
    expect(apiFetch).toHaveBeenCalledWith(
      '/v1/admin/reports/r1',
      expect.objectContaining({ body: JSON.stringify({ status: 'dismissed', closed_reason: 'duplicate', duplicate_of: '93702b44-1111-4222-8333-444455556666' }) }),
    )
  })

  it('Keep / Cancel closes without a change', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    const { onClose } = await render()
    await act(async () => button('Cancel')?.click())
    expect(onClose).toHaveBeenCalled()
    expect(patches()).toEqual([])
  })

  it('Dismiss sends one PATCH and reloads the list', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    const { onDismissed } = await render()
    await act(async () => button('Dismiss')?.click())
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ status: 'dismissed' }) }))
    expect(onDismissed).toHaveBeenCalledTimes(1)
  })

  // Since 2026-12-04 (ADR 0104) a person's own test report closes as "Test or false alarm" too.
  it('offers "Test or false alarm" on a person’s report and on a check, and stores it', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await render({ id: 'r1', source: 'site_audit' })
    expect(reasonValues()).toContain('false_alarm')

    await render({ id: 'r1', source: 'widget' })
    expect(reasonValues()).toContain('false_alarm')
    const select = document.body.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'false_alarm'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Closed as a test or false alarm: nobody is told.')
    await act(async () => button('Dismiss')?.click())
    expect(apiFetch).toHaveBeenCalledWith(
      '/v1/admin/reports/r1',
      expect.objectContaining({ body: JSON.stringify({ status: 'dismissed', closed_reason: 'false_alarm' }) }),
    )
  })

  it('a failed dismiss says so in plain English and does not reload', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'DB_ERROR', message: 'boom' } })
    const { onDismissed } = await render()
    await act(async () => button('Dismiss')?.click())
    expect(onDismissed).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Could not dismiss the report', expect.not.stringContaining('DB_ERROR'))
  })

  it('a refused dismiss gives the reason and stays open, so nothing typed is lost', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN_PROJECT', message: 'Your role in this app can read but not change it.' } })
    const { onClose } = await render()
    await act(async () => button('Dismiss')?.click())
    expect(onClose).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Could not dismiss the report', 'Your role in this app can read but not change it.')
  })
})
