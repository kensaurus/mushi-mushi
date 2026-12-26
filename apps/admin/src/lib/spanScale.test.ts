import { describe, expect, it } from 'vitest'
import { spanPlace, spanScale } from './spanScale'

const now = Date.parse('2026-12-25T00:00:00Z')
const span = (first: string, last: string) => ({ first, last })

describe('spanScale', () => {
  it('starts at the oldest first day and ends now', () => {
    const scale = spanScale([span('2026-12-15', '2026-12-20'), span('2026-12-05', '2026-12-06')], now)!
    expect(scale).toEqual({ from: Date.parse('2026-12-05'), to: now })
    expect(spanPlace(span('2026-12-05', '2026-12-25'), scale)).toEqual({ left: 0, width: 100 })
    expect(spanPlace(span('2026-12-15', '2026-12-20'), scale)).toEqual({ left: 50, width: 25 })
  })

  it('keeps the place of something seen once, with no width', () => {
    const scale = { from: now - 10, to: now }
    const once = new Date(now - 5).toISOString()
    expect(spanPlace(span(once, once), scale)).toEqual({ left: 50, width: 0 })
  })

  it('draws nothing from days it cannot read, or when all of it is just now', () => {
    expect(spanScale([], now)).toBeNull()
    expect(spanScale([span('no day', '2026-12-20')], now)).toBeNull()
    expect(spanScale([span('2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')], now)).toBeNull()
    expect(spanPlace(span('2026-12-01', 'no day'), { from: 0, to: now })).toBeNull()
  })

  it('never leaves the line when a day lies after now', () => {
    const scale = { from: now - 10, to: now }
    expect(spanPlace(span(new Date(now - 10).toISOString(), new Date(now + 90).toISOString()), scale)).toEqual({ left: 0, width: 100 })
  })
})
