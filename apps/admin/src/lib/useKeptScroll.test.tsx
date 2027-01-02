/**
 * @vitest-environment jsdom
 */
/**
 * FILE: apps/admin/src/lib/useKeptScroll.test.tsx
 * PURPOSE: A page opened from halfway down another one starts at its top; Back returns to the place
 *          that was read, also when the words of that page come later.
 */
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { useKeptScroll } from './useKeptScroll'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.unstubAllGlobals())

it('opens a page at its top, and Back returns to where it was read', async () => {
  let grew = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { grew = cb } observe() {} disconnect() {} })
  let go!: NavigateFunction
  let room = 2000
  const Shell = () => {
    const ref = useRef<HTMLElement | null>(null)
    const { pathname, hash } = useLocation()
    go = useNavigate()
    useKeptScroll(ref, pathname, hash)
    return createElement('main', { ref }, createElement('div', null, pathname))
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/home'] }, createElement(Shell))))
  const main = host.querySelector('main')!
  let top = 0
  // As a browser does it: never further down than there are words.
  Object.defineProperty(main, 'scrollTop', { get: () => top, set: (v: number) => { top = Math.min(v, room) } })
  const scroll = (v: number) => { main.scrollTop = v; main.dispatchEvent(new Event('scroll')) }

  scroll(900)
  await act(async () => go('/fixes'))
  expect(top).toBe(0)
  scroll(300)
  room = 0
  await act(async () => go(-1))
  expect([main.textContent, top]).toEqual(['/home', 0])
  room = 2000
  grew()
  expect(top).toBe(900)
  // A part above the place loads later, and the browser moves along with the words: still the place that was read.
  scroll(1315)
  grew()
  expect(top).toBe(900)
  // The person moves: from here on the page is theirs.
  window.dispatchEvent(new Event('keydown'))
  scroll(1200)
  grew()
  expect(top).toBe(1200)
  await act(async () => go(1))
  expect([main.textContent, top]).toEqual(['/fixes', 300])
  await act(async () => go('/home'))
  expect(top).toBe(0)
  act(() => root.unmount())
  host.remove()
})
