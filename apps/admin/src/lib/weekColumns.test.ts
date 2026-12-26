import { describe, expect, it } from 'vitest'
import { weekColumns } from './weekColumns'

describe('weekColumns', () => {
  it('keeps the place of the weeks without grades, oldest first', () => {
    const at = weekColumns([
      { weekStart: '2026-12-21', graded: 8, agreed: 6 },
      { weekStart: '2026-11-30', graded: 4, agreed: 4 },
    ])
    expect(at.map((c) => [c.id, c.whole, c.part])).toEqual([
      ['2026-11-30', 4, 4],
      ['2026-12-07', 0, 0],
      ['2026-12-14', 0, 0],
      ['2026-12-21', 8, 6],
    ])
  })

  it('has no columns without a readable week', () => {
    expect(weekColumns([])).toEqual([])
    expect(weekColumns([{ weekStart: 'no day', graded: 1, agreed: 1 }])).toEqual([])
  })
})
