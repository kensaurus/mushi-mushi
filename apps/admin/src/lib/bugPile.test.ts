import { describe, expect, it } from 'vitest'
import { bugsPerMark, markRule } from './bugPile'

describe('bugsPerMark', () => {
  it('draws one mark per bug while there is room', () => {
    expect(bugsPerMark([{ groups: [0, 0, 0], room: 0 }])).toBe(1)
    expect(bugsPerMark([{ groups: [1, 2], room: 3 }])).toBe(1)
    expect(markRule(1)).toBeNull()
  })

  it('takes the smallest round number that fits every pile', () => {
    expect(bugsPerMark([{ groups: [4, 34, 160, 202], room: 150 }])).toBe(5)
    // The fullest pile decides, for the whole picture.
    expect(bugsPerMark([{ groups: [57], room: 150 }, { groups: [40], room: 21 }])).toBe(2)
    expect(markRule(5)).toBe('One mark is up to 5 bugs.')
  })

  it('keeps a mark for a single critical bug among hundreds', () => {
    const unit = bugsPerMark([{ groups: [1, 399], room: 90 }])
    expect(unit).toBe(5)
    expect(Math.ceil(1 / unit)).toBe(1)
  })
})
