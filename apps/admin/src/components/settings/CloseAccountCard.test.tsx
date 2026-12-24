/**
 * @vitest-environment jsdom
 *
 * Closing an account cannot be undone: the dialog says what goes and stays, offers the download,
 * needs the email typed, keeps asking while the server still deletes apps, and shows what blocks it
 * instead of the button.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetch: vi.fn(), signOut: vi.fn(async () => true), error: vi.fn(), success: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: api.fetch }))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { email: 'me@example.com' }, signOut: api.signOut }) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: api.success, error: api.error }) }))
import { CloseAccountCard } from './CloseAccountCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PREVIEW = { apps: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }], reports: 41, teams_deleted: 1, teams_left: [{ name: 'Crew', members_staying: 3 }], blockers: [] as unknown[] }
let root: Root
beforeEach(async () => {
  vi.clearAllMocks()
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(CloseAccountCard))))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const press = (label: string) => act(async () => button(label)!.click())
const type = (value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>('#close-account-email')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('CloseAccountCard', () => {
  it('reads nothing until asked, then says what goes and what stays', async () => {
    expect(api.fetch).not.toHaveBeenCalled()
    api.fetch.mockResolvedValueOnce({ ok: true, data: PREVIEW })
    await press('Close account…')
    const text = document.body.textContent ?? ''
    expect(text).toContain('cannot be undone')
    expect(text).toContain('2 apps (One, Two) and 41 reports')
    expect(text).toContain('You leave Crew. 3 other members stay')
    expect(button('Download my data first')).toBeDefined()
  })

  it("names each team that loses something that was yours before you confirm", async () => {
    api.fetch.mockResolvedValueOnce({ ok: true, data: { ...PREVIEW, teams_losing: [{ name: 'Crew', lines: ['The worker "abc" stops.', 'Review follow-ups turn off: they use your own Cursor key.'] }] } })
    await press('Close account…')
    expect(document.body.textContent).toContain('Crew: The worker "abc" stops. Review follow-ups turn off: they use your own Cursor key. Its owners get one email about it.')
  })

  it('needs the email typed, and keeps going while apps are left', async () => {
    api.fetch.mockResolvedValueOnce({ ok: true, data: PREVIEW })
    await press('Close account…')
    expect(button('Close account')!.disabled).toBe(true)
    await type('you@example.com')
    expect(button('Close account')!.disabled).toBe(true)
    await type('Me@example.com')
    api.fetch.mockResolvedValueOnce({ ok: true, data: { closed: false, apps_left: 1 } }).mockResolvedValueOnce({ ok: true, data: { closed: true } })
    await press('Close account')
    expect(api.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2)
    expect(api.signOut).toHaveBeenCalledTimes(1)
  })

  it('stays signed in and says why when it stops', async () => {
    api.fetch.mockResolvedValueOnce({ ok: true, data: PREVIEW })
    await press('Close account…')
    await type('me@example.com')
    api.fetch.mockResolvedValueOnce({ ok: false, error: { message: 'Try again in a minute.' } })
    await press('Close account')
    expect(api.signOut).not.toHaveBeenCalled()
    expect(api.error).toHaveBeenCalledWith('Your account is not closed yet', 'Try again in a minute.')
  })

  it('shows what blocks it, with no way to confirm', async () => {
    api.fetch.mockResolvedValueOnce({ ok: true, data: { ...PREVIEW, blockers: [{ code: 'LEGAL_HOLD', message: '"One" is on legal hold.' }] } })
    await press('Close account…')
    expect(document.body.textContent).toContain('"One" is on legal hold.')
    expect(button('Close account')).toBeUndefined()
    expect(document.querySelector('#close-account-email')).toBeNull()
  })

  const closeWith = async (data: Record<string, unknown>, preview: Record<string, unknown> = PREVIEW) => {
    api.fetch.mockResolvedValueOnce({ ok: true, data: preview })
    await press('Close account…')
    const dialog = document.body.textContent ?? ''
    await type('me@example.com')
    api.fetch.mockResolvedValueOnce({ ok: true, data })
    await press('Close account')
    return dialog
  }

  it('says that a confirmation email was sent only when the server sent one', async () => {
    await closeWith({ closed: true, email_sent: true })
    expect(api.success).toHaveBeenLastCalledWith('Your account is closed', 'We sent you a confirmation email.')
    await closeWith({ closed: true, email_sent: false })
    expect(api.success).toHaveBeenLastCalledWith('Your account is closed', 'This server could not send a confirmation email. This message is your only confirmation.')
    // A server from before the field: nothing is claimed.
    await closeWith({ closed: true })
    expect(api.success).toHaveBeenLastCalledWith('Your account is closed', undefined)
  })

  it('leaves out invoices and the email to owners where the server has neither', async () => {
    const losing = { ...PREVIEW, teams_losing: [{ name: 'Crew', lines: ['The worker "abc" stops.'] }] }
    const own = await closeWith({ closed: true }, { ...losing, hosted: false, sends_email: false })
    expect(own).not.toContain('Invoices')
    expect(own).toContain('Crew: The worker "abc" stops. This server sends no email, so tell its owners yourself.')
    const hosted = await closeWith({ closed: true }, { ...losing, hosted: true, sends_email: true })
    expect(hosted).toContain('Invoices are kept as tax law requires.')
    expect(hosted).toContain('Its owners get one email about it.')
  })
})
