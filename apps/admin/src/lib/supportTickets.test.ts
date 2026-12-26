import { describe, expect, it } from 'vitest'
import { ticketSteps, type SupportTicket } from './supportTickets'

const base: SupportTicket = { id: 't', project_id: null, subject: 's', category: 'bug', status: 'open', plan_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', resolved_at: null }
const line = (over: Partial<SupportTicket>) => ticketSteps({ ...base, ...over }).map((s) => `${s.label} ${s.status} ${s.at ?? '-'}`.replace(/T00:00:00Z/, ''))

describe('ticketSteps', () => {
  it('names what has not happened yet, in the words of its kind', () => {
    expect(line({})).toEqual(['Sent passed 2026-12-01', 'Not answered yet idle -', 'Not shipped yet idle -'])
    expect(line({ category: 'billing' }).at(-1)).toBe('Not closed yet idle -')
  })

  it('gives the answer and the release their own dates', () => {
    expect(line({ status: 'resolved', resolved_at: '2026-12-08T00:00:00Z', admin_response: 'Yes', admin_responded_at: '2026-12-03T00:00:00Z', shipped_in_release_id: 'r', shipped_at: '2026-12-09T00:00:00Z' })).toEqual(['Sent passed 2026-12-01', 'Answered passed 2026-12-03', 'Shipped passed 2026-12-09'])
  })

  it('leaves the answer out where the message ended without one', () => {
    expect(line({ status: 'cancelled', cancelled_at: '2026-12-02T00:00:00Z' })).toEqual(['Sent passed 2026-12-01', 'Cancelled by you paused 2026-12-02'])
    expect(line({ status: 'closed', admin_response: '  ', resolved_at: '2026-12-04T00:00:00Z' })).toEqual(['Sent passed 2026-12-01', 'Closed passed 2026-12-04'])
  })
})
