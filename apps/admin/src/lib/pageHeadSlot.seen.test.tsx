// @vitest-environment jsdom
/** Until a page's head arrives, the top bar stands as it last stood on that page in a window this wide, so the
 *  page under it does not drop when the second line comes (2026-12-27). */
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HEAD_PLACE, useHeadLines } from './pageHeadSlot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KEY = 'mushi:head-lines'
beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The bar's lines with (`head`) or without the page's head in it, in a row `width` px wide. */
function modeOf(pathname: string, { width = 548, head = false, waitMs = 0 } = {}): string {
  let mode = ''
  const sized = (px: number) => (el: HTMLElement | null) => {
    if (!el) return
    el.getBoundingClientRect = () => ({ left: 0, right: px, width: px }) as DOMRect
    for (const k of ['scrollWidth', 'clientWidth']) Object.defineProperty(el, k, { configurable: true, get: () => px })
  }
  function Bar() {
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    mode = useHeadLines(slot, pathname).mode
    return createElement('div', { ref: sized(width), style: { padding: '0px' } },
      createElement('span', { ref: sized(61) }),
      createElement('div', { ref: setSlot }, head
        ? createElement('div', { 'data-head-views': '' }, createElement('ul', { role: 'tablist' }, createElement('li', { ref: sized(500) })))
        : null),
      createElement('span', { ref: sized(100) }))
  }
  // In the document: a row outside it has no padding to read, and the sum of the widths is no number.
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(createElement(Bar)))
  if (waitMs) act(() => void vi.advanceTimersByTime(waitMs))
  act(() => root.unmount())
  host.remove()
  return mode
}

it('stands as it last stood on this page before the head comes', () => {
  expect(modeOf('/reports')).toBe('one')
  expect(modeOf('/reports', { head: true })).toBe('two')
  expect(modeOf('/reports')).toBe('two')
  expect(modeOf('/reports/')).toBe('two')
})

it('does not carry it to another page or another width', () => {
  modeOf('/reports', { head: true })
  expect(modeOf('/fixes')).toBe('one')
  expect(modeOf('/reports', { width: 900 })).toBe('one')
})

it('keeps one entry for all bugs, without the id', () => {
  modeOf('/reports/11111111-1111-4111-8111-111111111111', { head: true })
  expect(modeOf('/reports/22222222-2222-4222-8222-222222222222')).toBe('two')
  expect(window.localStorage.getItem(KEY)).not.toContain('1111')
})

it('starts at one line when what is stored is broken or storage is shut', () => {
  for (const bad of ['{', 'null', '3', '{"/reports":{"mode":"nine","row":548}}', '{"/reports":7}']) {
    window.localStorage.setItem(KEY, bad)
    expect(modeOf('/reports')).toBe('one')
  }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  expect(modeOf('/reports', { head: true })).toBe('two')
})

it('gives the room back when no head comes, and keeps it for the next visit', () => {
  modeOf('/reports', { head: true })
  vi.useFakeTimers()
  try {
    expect(modeOf('/reports', { waitMs: 7_000 })).toBe('two')
    expect(modeOf('/reports', { waitMs: 9_000 })).toBe('one')
    expect(modeOf('/reports', { head: true, waitMs: 9_000 })).toBe('two')
  } finally {
    vi.useRealTimers()
  }
  expect(modeOf('/reports')).toBe('two')
})

it('an empty place takes the whole next line in every mode that has one', () => {
  // `up` draws no box of its own, so without this All apps dropped by 40 px on every visit (0.47 layout shift).
  expect(HEAD_PLACE.up).toMatch(/\bempty:block\b.*\bempty:order-last\b.*\bempty:basis-full\b/)
  expect(HEAD_PLACE.two).toMatch(/\border-last\b.*\bbasis-full\b/)
  expect(HEAD_PLACE.stack).toMatch(/\bempty:min-h-20!/)
})
