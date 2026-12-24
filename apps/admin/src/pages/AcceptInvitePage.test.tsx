/**
 * @vitest-environment jsdom
 *
 * mushi-report 14f56014: an invite opened while signed in as someone else said "sign out and sign
 * back in" with no way to do it from the page, and signing out elsewhere lost the invite.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const signOut = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'other@example.com' } }, loading: false, signOut }) }))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) =>
    path.startsWith('/v1/invitations/preview')
      ? {
          ok: true,
          data: {
            status: 'pending',
            invitation: { id: 'i1', email: 'invited@example.com', role: 'member', note: null, expires_at: '2027-01-01T00:00:00Z', created_at: '2026-12-20T00:00:00Z' },
            organization: { id: 'o1', name: 'Acme', slug: 'acme' },
            inviter: { email: 'boss@example.com', name: null },
          },
        }
      : { ok: false, error: { code: 'EMAIL_MISMATCH', message: 'invitation_email_mismatch' } },
  ),
}))

import { AcceptInvitePage } from './AcceptInvitePage'

it('switches account and comes back to the same invite', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  let at = ''
  const Spy = () => {
    const l = useLocation()
    at = l.pathname + l.search
    return null
  }
  const press = async (label: string) => {
    const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(label))!
    await act(async () => b.click())
  }
  await act(async () =>
    root.render(createElement(MemoryRouter, { initialEntries: ['/invite/accept?token=abc'] }, createElement(Spy), createElement(Routes, null, createElement(Route, { path: '/invite/accept', element: createElement(AcceptInvitePage) }), createElement(Route, { path: '*', element: null })))),
  )
  await press('Accept invitation')
  expect(signOut).not.toHaveBeenCalled()
  signOut.mockResolvedValueOnce(false)
  await press('Switch account')
  expect(at).toBe('/invite/accept?token=abc')
  await press('Switch account')
  expect(signOut).toHaveBeenCalledTimes(2)
  expect(at).toBe(`/login?next=${encodeURIComponent('/invite/accept?token=abc')}`)
  act(() => root.unmount())
  host.remove()
})
