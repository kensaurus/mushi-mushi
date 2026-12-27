// @vitest-environment jsdom
/** The step strip's two movements (ADR 0166): the way is drawn once in a tab, and one bar stands under the open step. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JourneyStrip } from './JourneyStrip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const strip = () => host.querySelector<HTMLElement>('[data-testid="journey-strip"]')!
const draw = (props: Partial<Parameters<typeof JourneyStrip>[0]> = {}) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(JourneyStrip, { place: 'home', now: {}, full: true, ...props }))))

beforeEach(() => {
  vi.useFakeTimers()
  window.sessionStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('draws the way the first time Home opens, ends, and does not draw it again in this tab', () => {
  draw()
  expect(strip().dataset.draw).toBe('')
  act(() => vi.advanceTimersByTime(2000))
  expect(strip().dataset.draw).toBeUndefined()
  draw({ place: 'catch', full: false })
  draw()
  expect(strip().dataset.draw).toBeUndefined()
})

it('waits for Home: a page with the low strip neither draws nor uses up the drawing', () => {
  draw({ place: 'fix', full: false })
  expect(strip().dataset.draw).toBeUndefined()
  draw()
  expect(strip().dataset.draw).toBe('')
})

it('shows the finished way when the browser keeps nothing', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  draw()
  expect(strip().dataset.draw).toBeUndefined()
  expect(strip().querySelector('.journey-line path')).not.toBeNull()
})

it('has one bar, under the open step, and none when no step is open', () => {
  const bars = () => [...strip().querySelectorAll('a')].filter((a) => a.querySelector('.bg-fg.h-0\\.75')).map((a) => a.dataset.testid ?? 'home')
  draw()
  expect(bars()).toEqual(['home'])
  draw({ place: 'check', full: false })
  expect(bars()).toEqual(['journey-step-check'])
  draw({ place: null, full: false })
  expect(bars()).toEqual([])
})

it('keeps a line for each count from the start, so the page does not move when it comes', () => {
  draw()
  const lines = () => [...strip().querySelectorAll('[data-testid^="journey-step-"] .min-h-5')]
  expect(lines()).toHaveLength(5)
  draw({ now: { catch: { line: '3 new bugs' } } })
  expect(lines()).toHaveLength(5)
  expect(lines()[0]!.textContent).toBe('3 new bugs')
})
