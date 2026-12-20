/**
 * Home's "whose voice" bar (owner's North Star UI spec, 2026-12-14, §3.6 item 2, §1.4): reports
 * by who wrote them, each part opening the Bugs list it counts, and one line when your users wrote
 * under 10%.
 */
import { describe, expect, it } from 'vitest'
import { USERS_SHARE_NOTE_BELOW, voiceListQuery, voiceModel } from './reporterVoice'

// Paid testers' count defaults to 0: most apps have none (owner's console audit, 2026-12-16).
const counts = (end_user: number | null, operator: number | null, agent: number | null, machine: number | null, all: number | null, tester: number | null = 0) =>
  ({ end_user, operator, tester, agent, machine, all })

describe('voiceModel', () => {
  it('splits the reports by writer, and each part links to the list it counts', () => {
    const m = voiceModel(counts(36, 13, 5, 611, 665))!
    expect(m.total).toBe(665)
    expect(m.parts.map((p) => [p.label, p.count, p.how])).toEqual([
      ['Your users', 36, 'Felt'],
      ['Your team', 13, 'Felt'],
      ['Agents', 5, 'Observed'],
      ['Machines and checks', 611, 'Observed'],
    ])
    expect(m.parts[0]!.href).toBe('/reports?status=active&days=30&reporter_kind=end_user')
    expect(m.unknown).toBe(0)
  })

  it('adds its note under 10% from your users, and not at 10%', () => {
    expect(USERS_SHARE_NOTE_BELOW).toBe(0.1)
    // 99 of 1,000 is 9.9%.
    expect(voiceModel(counts(99, 1, 0, 900, 1000))!.note).toBe('Only 99 of 1,000 reports came from your users. Numbers counted from reports count your users only; the rest count all activity in this app.')
    expect(voiceModel(counts(100, 0, 0, 900, 1000))!.note).toBeNull()
    // Nothing reported: no note, nothing to compare.
    expect(voiceModel(counts(0, 0, 0, 0, 0))!.note).toBeNull()
  })

  it("gives paid testers their own part, never counted as your users", () => {
    const m = voiceModel(counts(36, 13, 5, 600, 675, 21))!
    const tester = m.parts.find((p) => p.kind === 'tester')!
    expect([tester.label, tester.count, tester.how]).toEqual(['Paid testers', 21, 'Felt'])
    expect(tester.href).toBe('/reports?status=active&days=30&reporter_kind=tester')
    expect(m.parts.map((p) => p.kind)).toEqual(['end_user', 'operator', 'tester', 'agent', 'machine'])
    expect(m.parts[0]).toMatchObject({ kind: 'end_user', count: 36 })
    expect(m.unknown).toBe(0)
    // A paid tester's count missing draws nothing, as any other part's.
    expect(voiceModel(counts(36, 13, 5, 600, 675, null))).toBeNull()
  })

  it('counts reports with no writer stored apart, never as anyone', () => {
    expect(voiceModel(counts(10, 0, 0, 80, 100))!.unknown).toBe(10)
  })

  it('draws nothing while a count is missing: a part never reads as 0 because its read failed', () => {
    expect(voiceModel(counts(36, null, 5, 611, 665))).toBeNull()
    expect(voiceModel(counts(36, 13, 5, 611, null))).toBeNull()
  })

  it('never lets the parts add up to more than the whole', () => {
    expect(voiceModel(counts(10, 0, 0, 91, 100))!.total).toBe(101)
  })
})

describe('voiceListQuery', () => {
  it('is the Bugs list filter the bar reads and links to', () => {
    expect(voiceListQuery(null)).toBe('status=active&days=30')
    expect(voiceListQuery('agent')).toBe('status=active&days=30&reporter_kind=agent')
  })
})
