import { describe, expect, it } from 'vitest'
import { clickSignal } from './signalWords'

const said = (text: string) => {
  const s = clickSignal(text)
  return s && [s.words(s.clicks), s.page]
}

describe('clickSignal', () => {
  it.each([
    ['Rage click: 7x on button[Add to basket] at /basket', '7 rage clicks on "Add to basket"', '/basket'],
    ['Rage click: 3x on button[Play].inline-flex at /practice in /practice/ (captured by Sentry)', '3 rage clicks on "Play"', '/practice'],
    ['Dead click: 1x on img.hero', '1 dead click on an image', null],
    ['Rage tap: 4x on div at /', '4 rage taps on a part of the page', '/'],
    ['Rage click: 2x on button[type="submit"]', '2 rage clicks on a button', null],
    ['Rage click: 2x on a[aria-label="Track my order"] at /orders', '2 rage clicks on "Track my order"', '/orders'],
  ])('%s', (text, words, page) => expect(said(text)).toEqual([words, page]))

  it('leaves any other title alone', () => {
    expect(clickSignal('Pay button has no name')).toBeNull()
    expect(clickSignal(null)).toBeNull()
  })
})
