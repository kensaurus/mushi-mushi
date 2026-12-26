/**
 * @vitest-environment jsdom
 *
 * The ruler's marks stand at the tiers' own points, and the bar at the tester's.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { TrustRuler, trustSentence } from './TrustRuler'

const lefts = (html: string) => [...html.matchAll(/left:\s?min\(([\d.]+)%/g)].map((m) => Number(m[1]))

describe('TrustRuler', () => {
  it('puts each tier at its own points', () => {
    expect(lefts(renderToStaticMarkup(createElement(TrustRuler, { reputation: 41 })))).toEqual([0, 12.5, 37.5, 100])
  })

  it.each([[-10, '0%'], [0, '0%'], [50, '25%'], [900, '100%']])('fills up to %i reputation', (reputation, width) => {
    expect(renderToStaticMarkup(createElement(TrustRuler, { reputation }))).toContain(`width:${width}`)
  })

  it('says how far the next tier is, and stops at the top', () => {
    expect(trustSentence(41)).toBe('Silver tester with 41 reputation. Gold starts at 75: 34 to go, and each accepted report adds 7.')
    expect(trustSentence(200)).toBe('Platinum tester with 200 reputation, the top tier.')
  })
})
