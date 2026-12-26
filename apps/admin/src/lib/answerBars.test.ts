import { describe, expect, it } from 'vitest'
import { answerBars, MAX_ANSWER_BARS } from './answerBars'

describe('answerBars', () => {
  it('draws names with amounts, in the order of the answer', () => {
    expect(answerBars([{ category: 'visual', count: 4 }, { category: 'bug', count: 9 }])).toEqual({
      labelColumn: 'category',
      valueColumn: 'count',
      bars: [{ label: 'visual', value: 4 }, { label: 'bug', value: 9 }],
      max: 9,
    })
  })

  it('reads counts that come as text, days without their midnight and times with their minutes', () => {
    const at = answerBars([
      { bugs: '12', at: '2026-12-24T00:00:00+00:00' },
      { bugs: '0', at: '2026-12-25T09:30:00.123Z' },
    ])
    expect(at?.valueColumn).toBe('bugs')
    expect(at?.bars).toEqual([{ label: '2026-12-24', value: 12 }, { label: '2026-12-25 09:30', value: 0 }])
  })

  it.each([
    ['one row', [{ a: 'x', n: 1 }]],
    ['three columns', [{ a: 'x', b: 'y', n: 1 }, { a: 'z', b: 'y', n: 2 }]],
    ['two amounts', [{ a: 1, n: 1 }, { a: 2, n: 2 }]],
    ['no amount', [{ a: 'x', n: 'y' }, { a: 'z', n: 'y' }]],
    ['a missing amount', [{ a: 'x', n: null }, { a: 'z', n: 2 }]],
    ['an amount below zero', [{ a: 'x', n: -1 }, { a: 'z', n: 2 }]],
    ['a name twice', [{ a: 'x', n: 1 }, { a: 'x', n: 2 }]],
    ['a row without a name', [{ a: null, n: 1 }, { a: 'x', n: 2 }]],
    ['ids and years', [{ a: 'x', report_id: 1 }, { a: 'z', report_id: 2 }]],
    ['only zeros', [{ a: 'x', n: 0 }, { a: 'z', n: 0 }]],
    ['rows of another shape', [{ a: 'x', n: 1 }, { a: 'z', m: 2 }]],
    ['no rows of columns', [1, 2]],
    ['too many rows', Array.from({ length: MAX_ANSWER_BARS + 1 }, (_, i) => ({ a: `r${i}`, n: i }))],
  ])('leaves %s to the table', (_what, rows) => {
    expect(answerBars(rows)).toBeNull()
  })
})
