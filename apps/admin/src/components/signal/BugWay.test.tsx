import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { WAY_STEPS, wayPathTo, wayPath, wayPoint, type WayBox } from '../../lib/bugWay'
import { BugWay, BugWayMark, wayHeldInWords, wayInWords } from './BugWay'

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

  it('draws the climb red when the fix failed and the way back when it came back, all in one weight', () => {
    const failed = renderToStaticMarkup(<BugWay step="fixing" hold="failed" />)
    expect(failed).toContain('bug-way-failed')
    expect(renderToStaticMarkup(<BugWay step="fixing" hold="person" />)).not.toContain('bug-way-failed')
    expect(renderToStaticMarkup(<BugWay step="classified" back />)).toContain('bug-way-back')
    // One weight on the picture, none of a path's own.
    expect(failed).not.toMatch(/<path class="stroke[^>]*stroke-width/)
    expect(failed.match(/stroke-width="2\.5"/g)).toHaveLength(1)
  })

  it('says the step, that it came back and what holds it', () => {
    expect(wayInWords('classified')).toBe('Status: Sorted, step 2 of 5')
    expect(wayHeldInWords({ hold: 'failed', back: true })).toBe('It came back after a fix. The fix failed.')
    expect(wayHeldInWords({})).toBeNull()
    expect(renderToStaticMarkup(<BugWay step="fixing" hold="person" />)).toContain('It waits for a person.')
  })

  it('stands every word centred under its own mark, the last one too', () => {
    const html = renderToStaticMarkup(<BugWay step="received" />)
    const words = [...html.matchAll(/<li style="left:([\d.]+)%" class="([^"]*)"/g)]
    expect(words.map((m) => Number(m[1]))).toEqual(WAY_STEPS.map((s) => wayPoint({ ...box, width: 100 }, s).x))
    for (const m of words) expect(m[2]).toContain('-translate-x-1/2')
  })

  it('names the current step in the drawing and shows a time only where there is one', () => {
    const html = renderToStaticMarkup(<BugWay step="live" when={{ received: '2026-12-24T09:00:00Z' }} />)
    expect(html).toMatch(/data-current="true"><span[^>]*>Live</)
    expect(html.match(/<time/g)?.length ?? 0).toBeLessThanOrEqual(1)
  })
})
