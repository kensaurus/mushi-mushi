/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/AcceptInvitePage.states.test.tsx
 * PURPOSE: An invitation that is not there, could not be checked, has expired, was cancelled or was
 *          already accepted: each has its own sentence. "Not found" is only the server's own answer.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ preview: vi.fn(), accept: vi.fn() }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'invited@example.com' } }, loading: false, signOut: vi.fn() }) }))
vi.mock('../lib/supabase', () => ({
  apiFetch: (path: string) => (path.startsWith('/v1/invitations/preview') ? api.preview() : api.accept()),
}))

import { AcceptInvitePage } from './AcceptInvitePage'

const invite = (status: string) => ({
  ok: true,
  data: {
    status,
    invitation: { id: 'i1', email: 'invited@example.com', role: 'member', note: null, expires_at: '2099-01-01T00:00:00Z', created_at: '2099-01-01T00:00:00Z' },
    organization: { id: 'o1', name: 'Acme', slug: 'acme' },
    inviter: { email: 'boss@example.com', name: null },
  },
})
const refused = (code: string) => ({ ok: false, error: { code, message: 'words of the server' } })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  api.preview.mockReset()
  api.accept.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const open = () => act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/invite/accept?token=abc'] }, createElement(AcceptInvitePage))))
const press = (label: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click())

it.each(['NOT_FOUND', 'BAD_REQUEST'])('says not found when the server says so (%s)', async (code) => {
  api.preview.mockResolvedValue(refused(code))
  await open()
  expect(host.textContent).toContain('Invitation not found')
})

it.each(['NETWORK_ERROR', 'TIMEOUT', 'HTTP_ERROR', 'DB_ERROR'])('says it could not be checked otherwise, and tries again (%s)', async (code) => {
  api.preview.mockResolvedValueOnce(refused(code)).mockResolvedValue(invite('pending'))
  await open()
  expect(host.textContent).toContain('We could not check this invitation')
  expect(host.textContent).not.toMatch(/not found|words of the server/i)
  await press('Try again')
  expect(host.textContent).toContain('Join Acme')
})

it.each([
  ['expired', 'This invitation has expired'],
  ['revoked', 'This invitation was cancelled'],
  ['accepted', "You've already joined"],
])('an invitation that turned out %s while the page was open says so', async (status, sentence) => {
  api.preview.mockResolvedValueOnce(invite('pending')).mockResolvedValue(invite(status))
  api.accept.mockResolvedValue(refused('EXPIRED_OR_REVOKED'))
  await open()
  await press('Accept invitation')
  expect(host.textContent).toContain(sentence)
})
