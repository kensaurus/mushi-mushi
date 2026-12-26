/**
 * Timeline's month tiles (review r8 #15 #16): "Screens improved, 30 days 0" sat beside "Typical
 * score 8/10 from 6/10" and two screens that rose 2 points; "AI cost, 30 days $2.66" beside AI
 * spend's "$11.53".
 */
import { describe, expect, it } from 'vitest'
import { betterLine, SCREEN_CHECKS_COST, screensImprovedTile } from './timeline'

const mover = (from: number, to: number) => ({ key: `${from}-${to}`, label: 's', from, to })

describe('Screens improved counts what What changed lists', () => {
  it('counts the screens that rose 2+ points across a new version, with the ones that fell', () => {
    // The walk: 0 kept loop changes; 2 screens up (5→7, 6→8), 3 down.
    const m = { screens_improved: 0, runs: 10, movers: [mover(8, 4), mover(6, 3), mover(5, 7), mover(6, 8), mover(7, 5)], screens_up: 2, screens_down: 3 }
    expect(screensImprovedTile(m)).toEqual({ value: '2', detail: '3 worse · 10 checks' })
  })

  it('names improve-run changes when there are any', () => {
    expect(screensImprovedTile({ screens_improved: 4, runs: 1, movers: [], screens_up: 0, screens_down: 0 }).detail).toBe('0 worse · 1 check · 4 changed by an improve run')
  })

  it('an older server sends only the top five movers: the count is then a floor', () => {
    expect(screensImprovedTile({ screens_improved: 0, runs: 2, movers: [mover(1, 3)] }).value).toBe('1')
    expect(screensImprovedTile({ screens_improved: 0, runs: 2, movers: [mover(1, 3), mover(2, 4), mover(3, 5), mover(4, 6), mover(5, 3)] }).value).toBe('4+')
  })
})

describe('The page\'s answer says what it compares with', () => {
  it('names the first scored check on the line, with its date', () => {
    const line = betterLine([{ score: null, at: '2026-11-01T00:00:00Z' }, { score: 6, at: '2026-11-21T03:00:00Z' }, { score: 8, at: '2026-12-10T00:00:00Z' }])
    expect(line).toContain('21 Nov')
    expect(line).toContain('8.0 out of 10, up from 6.0')
  })
})

describe('the cost tile is the screen checks\' own', () => {
  it('says it is the screen checks\' part of AI spend', () => {
    expect(SCREEN_CHECKS_COST.label).toBe("Screen checks' AI cost, 30 days")
    expect(SCREEN_CHECKS_COST.hint).toContain('AI spend')
    expect(SCREEN_CHECKS_COST.hint).toContain('these included')
  })
})
