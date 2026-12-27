/**
 * FILE: apps/admin/src/lib/groundShape.test.ts
 * PURPOSE: What stands on the ground touches it, stays in its own place, and a hole never leaves the picture.
 */
import { describe, expect, it } from 'vitest'
import { appPlaces, appsGround, appsThatFit, columnsIn, FIX_PLACES, fixGround, groundY, HOME_PLACES, homeGround, pileUp } from './groundShape'

const WIDTHS = [320, 375, 768, 1040, 1440, 2320]

describe('the ground', () => {
  it.each(WIDTHS)('keeps every place inside the picture at %i px', (w) => {
    for (const points of [homeGround(w, 240), fixGround(w, 240)]) {
      for (let x = 0; x <= w; x += w / 40) {
        const y = groundY(points, x)
        expect(y).toBeGreaterThan(100)
        expect(y).toBeLessThan(240)
      }
    }
  })

  it('has the open bugs lowest and the confirmed ones highest', () => {
    const points = homeGround(1200, 240)
    const y = (p: keyof typeof HOME_PLACES) => groundY(points, 1200 * ((HOME_PLACES[p][0] + HOME_PLACES[p][1]) / 2))
    expect(y('open')).toBeGreaterThan(y('fixing'))
    expect(y('fixing')).toBeGreaterThan(y('live'))
    expect(y('live')).toBeGreaterThan(y('confirmed'))
    const fix = fixGround(1200, 240)
    expect(groundY(fix, 1200 * FIX_PLACES.classified)).toBeGreaterThan(groundY(fix, 1200 * FIX_PLACES.fixing))
  })

  it.each(WIDTHS)('piles bugs up inside their own place at %i px', (w) => {
    const [from, to] = [HOME_PLACES.open[0] * w, HOME_PLACES.open[1] * w]
    const cols = columnsIn(from, to, 25)
    const pile = pileUp(cols * 3, [from, to], () => 200, 25)
    expect(pile).toHaveLength(cols * 3)
    for (const [x, y] of pile) {
      expect(x - 12.5).toBeGreaterThanOrEqual(from - 0.01)
      expect(x + 12.5).toBeLessThanOrEqual(to + 0.01)
      expect(y).toBeLessThanOrEqual(200)
    }
  })

  it.each(WIDTHS)('digs one hole per app that fits, none over another, at %i px', (w) => {
    const n = appsThatFit(w, 40)
    const places = appPlaces(w, Array.from({ length: n }, (_, i) => i % 6), 11)
    places.forEach((p, i) => {
      expect(p.hole[1] + 9).toBeLessThanOrEqual((places[i + 1]?.x ?? w) + 0.01)
      expect(p.hole[1]).toBeGreaterThan(p.hole[0])
    })
    for (const [, y] of appsGround(w, 240, places)) expect(y).toBeLessThan(240)
  })
})
