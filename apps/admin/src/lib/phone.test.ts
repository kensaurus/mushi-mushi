import { describe, expect, it } from 'vitest'
import { AT_REST, slide, type SlideState } from './phone'

const page = { height: 3000, view: 700 }
const run = (tops: number[], from: SlideState = AT_REST, at = 1000, size = page) =>
  tops.reduce((s, top, i) => slide(s, { ...size, top }, at + i * 50), from)

describe('slide', () => {
  it('hides the line while reading down and brings it back on the way up', () => {
    const down = run([20, 60, 100, 140])
    expect(down.away).toBe(true)
    expect(run([700, 690, 670], { ...down, top: 720 }, 5000).away).toBe(false)
  })

  it('stays put for a small wobble', () => {
    const away: SlideState = { away: true, top: 600, run: 0, turnedAt: 0 }
    expect(run([610, 600, 590, 600, 590], away, 5000).away).toBe(true)
  })

  it('is always there at the top', () => {
    expect(run([30], { away: true, top: 40, run: 0, turnedAt: 0 }, 5000).away).toBe(false)
  })

  it('stays on a page with little to scroll', () => {
    expect(run([20, 60, 100], AT_REST, 1000, { height: 800, view: 700 }).away).toBe(false)
  })

  it('does not take its own change of height, or a bounce at the end, for a turn', () => {
    const end = page.height - page.view
    const hidden = slide({ ...AT_REST, top: end - 40 }, { ...page, top: end }, 1000)
    expect(hidden.away).toBe(true)
    // The page is 48 px taller now, so the browser pulls the scroll back.
    const settled = slide(hidden, { height: page.height, view: page.view + 48, top: end - 48 }, 1100)
    expect(settled.away).toBe(true)
    // iOS: past the end, then back to it.
    const bounced = run([end + 60, end + 20, end - 48], settled, 5000, { height: page.height, view: page.view + 48 })
    expect(bounced.away).toBe(true)
  })
})
