/** The Slack link page shows who will act as whom before anyone links (ADR 0093). */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ apiFetch }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: { user: { email: 'sam@acme.example' } } }) }))
import { SlackLinkPage } from './SlackLinkPage'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const open = async (preview: unknown) => {
  apiFetch.mockResolvedValue(preview)
  await act(async () => root.render(<MemoryRouter initialEntries={['/slack/link?token=t']}><SlackLinkPage /></MemoryRouter>))
}

it('says which Slack user, in which workspace, will act as which account, and links only on the button', async () => {
  await open({ ok: true, data: { slackTeamId: 'T0ACME123', slackUserId: 'U0SAM4567', expiresAt: '' } })
  const facts = [...host.querySelectorAll('dl > div')].map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])
  expect(facts).toEqual([['Slack user ID', 'U0SAM4567'], ['Slack workspace ID', 'T0ACME123'], ['Signed in as', 'sam@acme.example']])
  expect(host.textContent).toContain('on the apps where your role allows it')
  expect(apiFetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Link my Slack account'))!.click() })
  expect(host.querySelector('h1')?.textContent).toBe('Slack account linked')
})

it('a used link says how to get a new one, without a button', async () => {
  await open({ ok: false, error: { code: 'LINK_INVALID', message: 'x' } })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Press the button in Slack again')
  expect(host.querySelector('button')).toBeNull()
})
