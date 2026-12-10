/**
 * The operator's decisions row on Home. Review r4 R4-3 (2026-12-10) showed it only past 14 days,
 * below the bugs; review r7 S5 (the lead, on the owner's delegation, 2026-12-11) counts every
 * decision still waiting and names how many are over 14 days, and the row leads Needs you with
 * the person's other gates (lib/homeOwnerGates.ts). Only the platform operator gets it. The clock
 * is passed in.
 */
import { describe, expect, it } from 'vitest'
import { waitingDecisionsGate } from './delegatedDecisions'
import generated from './delegatedDecisions.generated.json'

const DOC = 'https://github.com/kensaurus/mushi-mushi/blob/master/docs/experience/delegated-decisions.md'

const decisions = [
  { id: 'D1', title: 'Stage 2 never reads the raw report text', date: '2026-12-08', status: 'proposed', anchor: 'd1-stage-2-never-reads-the-raw-report-text' },
  { id: 'D2', title: 'Accepted long ago', date: '2026-11-01', status: 'accepted', anchor: 'd2-accepted-long-ago' },
  { id: 'D3', title: 'Changed long ago', date: '2026-11-01', status: 'changed', anchor: 'd3-changed-long-ago' },
  { id: 'D10', title: 'A day later', date: '2026-12-09', status: 'proposed', anchor: 'd10-a-day-later' },
  { id: 'D27', title: 'Recent', date: '2026-12-20', status: 'proposed', anchor: 'd27-recent' },
]

const at = (iso: string) => new Date(iso)

describe('waitingDecisionsGate', () => {
  it('counts every decision still waiting, not only the overdue ones, and names the oldest', () => {
    const row = waitingDecisionsGate({ isOperator: true, now: at('2026-12-21T12:00:00Z'), decisions })!
    // D1 13 days, D10 12 days, D27 1 day: none over 14 days yet, all three waiting.
    expect(row.text).toBe('3 decisions made on your behalf are waiting for your answer (oldest D1, 13 days).')
    expect(row.count).toBe(3)
    expect(row.action).toEqual({ label: 'Read and answer', to: `${DOC}#d1-stage-2-never-reads-the-raw-report-text`, external: true })
  })

  it('says how many are over 14 days', () => {
    const row = waitingDecisionsGate({ isOperator: true, now: at('2026-12-24T12:00:00Z'), decisions })!
    // D1 (16 days) and D10 (15 days) are overdue; D27 (4 days) is not.
    expect(row.text).toBe('3 decisions made on your behalf are waiting for your answer (oldest D1, 16 days). 2 of them are over 14 days old.')
  })

  it('one decision: no "of them"', () => {
    const one = [decisions[0]]
    expect(waitingDecisionsGate({ isOperator: true, now: at('2026-12-09T00:00:00Z'), decisions: one })!.text).toBe(
      '1 decision made on your behalf is waiting for your answer (D1, 1 day).',
    )
    expect(waitingDecisionsGate({ isOperator: true, now: at('2026-12-30T00:00:00Z'), decisions: one })!.text).toBe(
      '1 decision made on your behalf is waiting for your answer (D1, 22 days). It is over 14 days old.',
    )
  })

  it('never counts an accepted or changed decision; with none waiting, no row', () => {
    const answered = decisions.map((d) => ({ ...d, status: 'accepted' }))
    expect(waitingDecisionsGate({ isOperator: true, now: at('2027-01-30T00:00:00Z'), decisions: answered })).toBeNull()
  })

  it('on a tie in age, names the lower decision number (D9 before D10)', () => {
    const tie = [
      { id: 'D10', title: 'Ten', date: '2026-12-01', status: 'proposed', anchor: 'd10-ten' },
      { id: 'D9', title: 'Nine', date: '2026-12-01', status: 'proposed', anchor: 'd9-nine' },
    ]
    const row = waitingDecisionsGate({ isOperator: true, now: at('2026-12-20T00:00:00Z'), decisions: tie })!
    expect(row.text).toContain('(oldest D9, 19 days)')
    expect(row.action.to).toBe(`${DOC}#d9-nine`)
  })

  it('is for the platform operator only: a customer, or a flag still loading, gets nothing', () => {
    const late = at('2027-03-01T00:00:00Z')
    expect(waitingDecisionsGate({ isOperator: false, now: late, decisions })).toBeNull()
    expect(waitingDecisionsGate({ isOperator: undefined, now: late, decisions })).toBeNull()
  })

  it('reads the generated list by default and counts every proposed entry in it', () => {
    const row = waitingDecisionsGate({ isOperator: true, now: at('2026-12-11T12:00:00Z') })
    const proposed = generated.filter((d) => d.status === 'proposed').length
    expect(row?.count ?? 0).toBe(proposed)
  })
})
