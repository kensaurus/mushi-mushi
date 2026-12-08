/**
 * The console side of the Experience Breakdown Taxonomy (ADR 0131): the Bugs list filter value,
 * Home's grid model (a cell's link lists exactly the reports it counts), and the layer marks.
 */

import { describe, expect, it } from 'vitest'
import {
  breakdownFilterLabel,
  flowBreaksHref,
  flowBreaksModel,
  hasBreakdown,
  hypothesisMark,
  sanitizeBreakdown,
  type ExperienceHeatRow,
} from './experienceView'

const row = (over: Partial<ExperienceHeatRow>): ExperienceHeatRow => ({
  area: 'Checkout',
  family: 'T',
  code: 'ack',
  reporter_kind: 'end_user',
  n: 1,
  ...over,
})

describe('sanitizeBreakdown', () => {
  it('keeps a code or a family letter and drops anything else', () => {
    expect(sanitizeBreakdown('ack')).toBe('ack')
    expect(sanitizeBreakdown('R')).toBe('R')
    expect(sanitizeBreakdown('crash')).toBe('')
    expect(sanitizeBreakdown('r')).toBe('')
    expect(sanitizeBreakdown(null)).toBe('')
  })

  it('labels a filter value in plain words', () => {
    expect(breakdownFilterLabel('mis')).toBe("Numbers don't agree")
    expect(breakdownFilterLabel('T')).toBe('Time')
    expect(breakdownFilterLabel('zzz')).toBeNull()
  })
})

describe('flowBreaksModel', () => {
  const data = {
    days: 30,
    rows: [
      row({ n: 3 }),
      row({ code: 'wait', n: 1 }),
      row({ reporter_kind: 'agent', n: 5 }),
      row({ area: 'Settings', family: 'R', code: 'mis', n: 2 }),
      row({ area: null, n: 4 }),
      row({ area: 'Checkout', family: 'N', code: 'none', n: 9 }),
    ],
  }

  it("counts your users' reports by default, worst area first, family by family", () => {
    const m = flowBreaksModel(data, 'users')
    expect(m.rows.map((r) => [r.area, r.total])).toEqual([
      ['Checkout', 4],
      ['Settings', 2],
    ])
    expect(m.rows[0].cells.T).toMatchObject({ n: 4, top: 'ack' })
    expect(m.rows[0].cells.R).toBeUndefined()
    expect(m.noArea).toBe(4)
    expect(m.total).toBe(10)
    expect(m.max).toBe(4)
  })

  it('adds the team, agents and machines when asked', () => {
    const m = flowBreaksModel(data, 'everyone')
    expect(m.rows[0]).toMatchObject({ area: 'Checkout', total: 9 })
    expect(m.max).toBe(9)
  })

  it("links a cell to the Bugs list with the filters the server counted with", () => {
    const m = flowBreaksModel(data, 'users')
    const href = m.rows[0].cells.T!.href
    const q = new URLSearchParams(href.split('?')[1])
    expect(href.startsWith('/reports?')).toBe(true)
    expect(Object.fromEntries(q)).toEqual({ status: 'active', days: '30', area: 'Checkout', breakdown: 'T', reporter_kind: 'end_user' })
    expect(flowBreaksHref({ area: 'A & B', breakdown: 'R', days: 7, scope: 'everyone' })).toBe('/reports?status=active&days=7&area=A+%26+B&breakdown=R')
  })

  it('counts a report with no stored author only under Everyone', () => {
    const d = { days: 30, rows: [row({ reporter_kind: 'unknown', n: 2 })] }
    expect(flowBreaksModel(d, 'users').total).toBe(0)
    expect(flowBreaksModel(d, 'everyone').rows[0]).toMatchObject({ area: 'Checkout', total: 2 })
  })

  it('keeps at most the asked number of rows', () => {
    const many = { days: 30, rows: Array.from({ length: 12 }, (_, i) => row({ area: `Area ${i}`, n: i + 1 })) }
    const m = flowBreaksModel(many, 'users', 8)
    expect(m.rows).toHaveLength(8)
    expect(m.rows[0].area).toBe('Area 11')
  })
})

describe('layer marks and visibility', () => {
  it('reads a test result as one of three marks', () => {
    expect(hypothesisMark({ test_result: 'supports' })).toBe('supports')
    expect(hypothesisMark({ test_result: 'refutes' })).toBe('refutes')
    expect(hypothesisMark({ test_result: 'inconclusive' })).toBe('untested')
    expect(hypothesisMark({ test_result: null })).toBe('untested')
  })

  it('shows the strip only for a real breakdown', () => {
    expect(hasBreakdown({ eb_primary: 'dup' })).toBe(true)
    expect(hasBreakdown({ eb_primary: 'none' })).toBe(false)
    expect(hasBreakdown({ eb_primary: null })).toBe(false)
    expect(hasBreakdown({ eb_primary: 'crash' })).toBe(false)
  })
})
