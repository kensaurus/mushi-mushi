import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { WAY_STEPS, wayPathTo, wayPath, wayPoint, type WayBox } from '../../lib/bugWay'
import { BugWayMark, wayHeldInWords, wayInWords } from './BugWay'

const box: WayBox = { width: 400, top: 10, floor: 60, round: 8 }

describe("the bug's way", () => {
  it('stands low while the bug hurts and level once the fix is live', () => {
    expect(WAY_STEPS.map((s) => wayPoint(box, s).y)).toEqual([60, 60, 35, 10, 10])
  })

  it('goes from left to right, and ends at the step it is drawn to', () => {
    const xs = WAY_STEPS.map((s) => wayPoint(box, s).x)
    expect([...xs].sort((a, b) => a - b)).toEqual(xs)
    for (const s of WAY_STEPS.slice(0, 4)) {
      const { x, y } = wayPoint(box, s)
      expect(wayPathTo(box, s).endsWith(`L${x} ${y}`)).toBe(true)
    }
    expect(wayPathTo(box, 'confirmed')).toBe(wayPath(box))
  })

  it('draws a number everywhere, also at the size of a word', () => {
    for (const s of WAY_STEPS) expect(renderToStaticMarkup(<BugWayMark step={s} back />)).not.toMatch(/NaN|undefined/)
  })

  it('draws the climb red when the fix failed, and the way back when it came back', () => {
    const red = (html: string) => html.match(/stroke-danger/g)?.length ?? 0
    expect(red(renderToStaticMarkup(<BugWayMark step="fixing" hold="failed" />))).toBe(1)
    expect(red(renderToStaticMarkup(<BugWayMark step="fixing" hold="person" />))).toBe(0)
    expect(red(renderToStaticMarkup(<BugWayMark step="classified" back />))).toBe(1)
  })

  it('says the step, that it came back and what holds it', () => {
    expect(wayInWords('classified')).toBe('Status: Sorted, step 2 of 5')
    expect(wayHeldInWords({ hold: 'failed', back: true })).toBe('It came back after a fix. The fix failed.')
    expect(wayHeldInWords({})).toBeNull()
    expect(wayHeldInWords({ hold: 'person' })).toBe('It waits for a person.')
  })
})
