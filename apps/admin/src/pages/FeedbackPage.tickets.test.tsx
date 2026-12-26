/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/FeedbackPage.tickets.test.tsx
 * PURPOSE: Help & support's list: what each tab asks the server for, what a row says, going through the
 *          pages, and a ticket opened from a link.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupportTicket } from '../lib/supportTickets'

const h = vi.hoisted(() => ({ tickets: [] as unknown[], total: undefined as number | undefined, error: null as string | null, asked: '', stats: {} as Record<string, unknown> }))
vi.mock('../lib/usePageData', async () => {
  const { EMPTY_FEEDBACK_STATS } = await import('../components/feedback/types')
  return {
    usePageData: (path: string | null) => {
      const list = path?.startsWith('/v1/admin/support/tickets')
      if (list) h.asked = path!.split('?')[1]!
      const data = list ? { tickets: h.tickets, total: h.total } : path?.startsWith('/v1/admin/projects') ? { projects: [{ id: 'p1', name: 'Bakery' }, { id: 'p2', name: 'Harbour' }] } : { ...EMPTY_FEEDBACK_STATS, hasAnyProject: true, totalTickets: 3, activeTickets: 2, ...h.stats }
      return { data, loading: false, error: list ? h.error : null, errorCode: null, reload: vi.fn(), lastFetchedAt: null, isValidating: false }
    },
  }
})
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ loading: false, has: () => true, planName: 'pro', isSuperAdmin: false }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ strip, children }: { strip?: unknown; children?: unknown }) => createElement('header', null, strip as never, children as never),
}))

import { FeedbackPage } from './FeedbackPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ticket = (id: string, over: Partial<SupportTicket> = {}): SupportTicket => ({
  id, project_id: 'p1', subject: `Ticket ${id}`, body: 'What happened', category: 'bug', status: 'open', plan_id: null, created_at: '2026-12-19T09:00:00Z', updated_at: '2026-12-19T09:00:00Z', resolved_at: null, ...over,
})

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { where = useLocation().search; return null }
const open = (at: string) => act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(FeedbackPage), createElement(Where))))
const list = () => host.querySelector('[aria-label="What you sent"]')
const rows = () => [...(list()?.children ?? [])].map((r) => r.textContent!)
const button = (words: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === words)!
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const asked = () => Object.fromEntries(new URLSearchParams(h.asked))

beforeEach(() => {
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Object.assign(h, { tickets: [ticket('a'), ticket('b', { project_id: 'p2', category: 'feature', status: 'in_progress', admin_response: 'On it.' }), ticket('c', { project_id: null, status: 'resolved', admin_response: 'Done.', release: { id: 'v', version: '1.4.0', title: 'Better maps' } as never })], total: undefined, error: null, asked: '', stats: {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Help & support, the list', () => {
  it('a row names its kind, its app, what became of it with the dates, and the release that shipped it', async () => {
    await open('/feedback?tab=all')
    const [a, b, c] = rows()
    expect(a).toMatch(/Ticket a.*Bakery \(this app\)/)
    expect(b).toMatch(/Ticket b.*Harbour/)
    expect(b).not.toContain('(this app)')
    expect(c).toMatch(/Ticket c.*Shipped in v1\.4\.0, Better maps/)
    const steps = [...list()!.querySelectorAll('[data-testid="step-line"]')].map((l) => [...l.children].map((s) => [s.getAttribute('data-status'), s.textContent!.replace(/\d.*| ago.*|(last|yester).*/, '')].join(' ')))
    expect(steps).toEqual([
      ['passed Sent', 'idle Not answered yet', 'idle Not shipped yet'],
      ['passed Sent', 'passed Answered', 'running In progress'],
      ['passed Sent', 'passed Answered', 'passed Shipped'],
    ])
  })

  it('Active asks the server for open ones, so an old one is not lost behind the newest 50', async () => {
    await open('/feedback?tab=active')
    expect(asked()).toEqual({ limit: '50', page: '0', status: 'active' })
    expect(rows()).toHaveLength(2)
  })

  it('Shipped and the two kinds ask the server too', async () => {
    await open('/feedback?tab=shipped')
    expect(asked()).toEqual({ limit: '50', page: '0', shipped: '1' })
    await click(button('All3'))
    await click(button('Features'))
    expect(asked()).toEqual({ limit: '50', page: '0', category: 'feature' })
  })

  it('goes through the pages, and another kind starts on its first page', async () => {
    h.total = 120
    await open('/feedback?tab=all')
    expect(host.textContent).toContain('1–50 of 120')
    expect((button('Newer') as HTMLButtonElement).disabled).toBe(true)
    await click(button('Older'))
    await click(button('Older'))
    expect(host.textContent).toContain('101–120 of 120')
    expect((button('Older') as HTMLButtonElement).disabled).toBe(true)
    await click(button('Bugs'))
    expect(asked()).toEqual({ limit: '50', page: '0', category: 'bug' })
  })

  it('says what is empty, and a failed read says that it failed', async () => {
    h.tickets = []
    await open('/feedback?tab=active')
    expect(host.textContent).toContain('No active submissions')
    act(() => root.unmount())
    root = createRoot(host)
    h.error = 'Server error'
    await open('/feedback?tab=active')
    expect(host.textContent).toContain('Server error')
    expect(host.textContent).not.toContain('No active submissions')
  })
})

describe('Help & support, the first part', () => {
  const filled = () => [...document.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())

  it('leads with the answer that waits, and its button opens the message', async () => {
    h.stats = { awaitingReply: 2, topPriority: 'reply', topTicketId: 'b', topTicketSubject: 'Ticket b' }
    await open('/feedback')
    expect(host.querySelector('[data-testid="feedback-answer"]')?.textContent).toContain('The team answered: Ticket b')
    expect(host.querySelector('[data-testid="feedback-answer"]')?.textContent).toContain('1 more answer below')
    expect(filled()).toEqual(['Read the answer'])
    await click(button('Read the answer'))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('On it.')
  })

  it('says how the messages stand while nothing waits, over all of them', async () => {
    h.stats = { shippedTickets: 1, topPriority: 'active' }
    await open('/feedback?tab=overview')
    expect(host.querySelector('[data-testid="feedback-standing"]')?.textContent).toBe('2 messages are open. The team answers here and by mail. 1 shipped.')
    expect(filled()).toEqual(['Report a bug'])
    expect(rows()).toHaveLength(3)
  })
})

describe('Help & support, one ticket', () => {
  it('a row opens it', async () => {
    await open('/feedback?tab=all')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click(button('Ticket b'))
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('On it.')
  })

  it('a link opens it once: closing takes it out of the address', async () => {
    await open('/feedback?tab=all&ticket=b')
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Ticket b')
    await click(document.querySelector('[role="dialog"] button[aria-label^="Close"]')!)
    expect(where).toBe('?tab=all')
  })
})
