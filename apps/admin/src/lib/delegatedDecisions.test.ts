/**
 * The operator's stale-decisions row on Home (review r4 R4-3, 2026-12-10): a decision still
 * "proposed" more than 14 whole days after its date comes back in Needs you; before that, and for
 * anyone but the platform operator, Needs you is left as it was. The clock is passed in.
 */
import { describe, expect, it } from 'vitest'
import { needsYouWithStaleDecisions } from './delegatedDecisions'
import type { HomeSection, NeedsYouItem } from './projectHome'

const DOC = 'https://github.com/kensaurus/mushi-mushi/blob/master/docs/experience/delegated-decisions.md'

const decisions = [
  { id: 'D1', title: 'Stage 2 never reads the raw report text', date: '2026-12-08', status: 'proposed', anchor: 'd1-stage-2-never-reads-the-raw-report-text' },
  { id: 'D2', title: 'Accepted long ago', date: '2026-11-01', status: 'accepted', anchor: 'd2-accepted-long-ago' },
  { id: 'D3', title: 'Changed long ago', date: '2026-11-01', status: 'changed', anchor: 'd3-changed-long-ago' },
  { id: 'D10', title: 'A day later', date: '2026-12-09', status: 'proposed', anchor: 'd10-a-day-later' },
  { id: 'D27', title: 'Recent', date: '2026-12-20', status: 'proposed', anchor: 'd27-recent' },
]

const bug: NeedsYouItem = { id: 'critical_waiting', impact: 90, text: '1 critical bug is open.', action: { label: 'Open', to: '/reports' } }
const sdk: NeedsYouItem = { id: 'sdk_upgrade', impact: 30, text: 'Update the Mushi SDK.', action: { label: 'Update', to: '/connect' } }
const ok = (data: NeedsYouItem[]): HomeSection<NeedsYouItem[]> => ({ status: 'ok', data, connect: null, error: null })
const at = (iso: string) => new Date(iso)
const rows = (s: HomeSection<NeedsYouItem[]>) => s.data ?? []
const decisionRow = (s: HomeSection<NeedsYouItem[]>) => rows(s).find((i) => i.id === 'delegated_decisions')

describe('needsYouWithStaleDecisions', () => {
  it('shows nothing at exactly 14 days, and the row once the oldest is 15 days old', () => {
    const section = ok([bug])
    // D1 is dated 2026-12-08: 14 whole days at the last second of 12-22.
    expect(needsYouWithStaleDecisions(section, { isOperator: true, now: at('2026-12-22T23:59:59Z'), decisions })).toBe(section)
    const next = needsYouWithStaleDecisions(section, { isOperator: true, now: at('2026-12-23T00:00:00Z'), decisions })
    const row = decisionRow(next)!
    expect(row.text).toBe('1 decision made on your behalf is waiting for your answer (D1, 15 days).')
    expect(row.action).toEqual({ label: 'Read and answer', to: `${DOC}#d1-stage-2-never-reads-the-raw-report-text`, external: true })
  })

  it('counts only the overdue ones and names the oldest', () => {
    const next = needsYouWithStaleDecisions(ok([]), { isOperator: true, now: at('2026-12-24T12:00:00Z'), decisions })
    // D1 (16 days) and D10 (15 days); D27 is 4 days old and not counted.
    expect(decisionRow(next)!.text).toBe('2 decisions made on your behalf are waiting for your answer (oldest D1, 16 days).')
  })

  it('never counts an accepted or changed decision, however old', () => {
    const next = needsYouWithStaleDecisions(ok([]), { isOperator: true, now: at('2027-01-30T00:00:00Z'), decisions })
    expect(decisionRow(next)!.text).toBe('3 decisions made on your behalf are waiting for your answer (oldest D1, 53 days).')
    const answered = decisions.map((d) => ({ ...d, status: 'accepted' }))
    const section = ok([])
    expect(needsYouWithStaleDecisions(section, { isOperator: true, now: at('2027-01-30T00:00:00Z'), decisions: answered })).toBe(section)
  })

  it('on a tie in age, names the lower decision number (D9 before D10)', () => {
    const tie = [
      { id: 'D10', title: 'Ten', date: '2026-12-01', status: 'proposed', anchor: 'd10-ten' },
      { id: 'D9', title: 'Nine', date: '2026-12-01', status: 'proposed', anchor: 'd9-nine' },
    ]
    const row = decisionRow(needsYouWithStaleDecisions(ok([]), { isOperator: true, now: at('2026-12-20T00:00:00Z'), decisions: tie }))!
    expect(row.text).toContain('(oldest D9, 19 days)')
    expect(row.action.to).toBe(`${DOC}#d9-nine`)
  })

  it('goes below every bug and release row: it never pushes one out', () => {
    const next = needsYouWithStaleDecisions(ok([sdk, bug]), { isOperator: true, now: at('2026-12-30T00:00:00Z'), decisions })
    expect(rows(next).map((i) => i.id)).toEqual(['critical_waiting', 'sdk_upgrade', 'delegated_decisions'])
  })

  it('is for the platform operator only: a customer, or a flag still loading, gets Needs you unchanged', () => {
    const section = ok([bug])
    const late = at('2027-03-01T00:00:00Z')
    expect(needsYouWithStaleDecisions(section, { isOperator: false, now: late, decisions })).toBe(section)
    expect(needsYouWithStaleDecisions(section, { isOperator: undefined, now: late, decisions })).toBe(section)
  })

  it('leaves a section that did not load alone', () => {
    const failed: HomeSection<NeedsYouItem[]> = { status: 'error', data: null, connect: null, error: 'timeout' }
    expect(needsYouWithStaleDecisions(failed, { isOperator: true, now: at('2027-03-01T00:00:00Z'), decisions })).toBe(failed)
  })

  it('reads the generated list by default: on 2026-12-10 every decision is at most two days old', () => {
    const section = ok([])
    expect(needsYouWithStaleDecisions(section, { isOperator: true, now: at('2026-12-10T12:00:00Z') })).toBe(section)
  })
})
