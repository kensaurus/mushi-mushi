import { describe, expect, it } from 'vitest'
import { changeWords, unknownKnownRows } from './unknownKnowns'

describe('unknownKnownRows', () => {
  it('takes the newest count per kind, the change since the one before, in a fixed order', () => {
    const rows = unknownKnownRows({
      todo: [{ ts: '2026-12-07T00:00:00Z', value: 50 }, { ts: '2026-12-14T00:00:00Z', value: 52 }],
      emptyCatch: [{ ts: '2026-12-14T00:00:00Z', value: 387 }, { ts: '2026-12-07T00:00:00Z', value: 390 }],
      tsSuppress: [{ ts: '2026-12-14T00:00:00Z', value: 53 }],
    })
    expect(rows.map((r) => [r.kind, r.value, r.change])).toEqual([
      ['emptyCatch', 387, -3],
      ['tsSuppress', 53, null],
      ['todo', 52, 2],
    ])
    expect(rows[0]!.label).toBe('Errors caught and dropped')
    expect(rows[0]!.at).toBe('2026-12-14T00:00:00Z')
  })

  it('keeps a kind it does not know, by its own name, after the known ones', () => {
    const rows = unknownKnownRows({ newKind: [{ ts: '2026-12-14T00:00:00Z', value: 1 }], todo: [{ ts: '2026-12-14T00:00:00Z', value: 2 }] })
    expect(rows.map((r) => r.label)).toEqual(['TODO and FIXME notes', 'newKind'])
  })

  it('is empty with no series', () => {
    expect(unknownKnownRows(undefined)).toEqual([])
    expect(unknownKnownRows({ todo: [] })).toEqual([])
  })
})

describe('changeWords', () => {
  it('says the change in plain marks', () => {
    expect(changeWords(null)).toBeNull()
    expect(changeWords(0)).toBe('no change')
    expect(changeWords(3)).toBe('+3')
    expect(changeWords(-2)).toBe('−2')
  })
})
