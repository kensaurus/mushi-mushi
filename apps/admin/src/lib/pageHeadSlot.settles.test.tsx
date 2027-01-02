// @vitest-environment jsdom
/** At 820 px the Queue's top bar changed its layout on every frame (2026-12-25): the words "Updates paused" show
 *  or hide by the width of the place, and the place changes with the layout that was chosen. */
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useHeadLines } from './pageHeadSlot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => vi.unstubAllGlobals())

it('settles when the tools are narrow in one layout and wide in the other', () => {
  const fire: Array<() => void> = []
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire.push(cb) } observe() {} disconnect() {} })
  const modes: string[] = []
  const sized = (el: HTMLElement | null, width: () => number) => {
    if (!el) return
    el.getBoundingClientRect = () => ({ left: 0, right: width(), width: width() }) as DOMRect
    Object.defineProperty(el, 'scrollWidth', { configurable: true, get: width })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: width })
  }
  function Bar() {
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    const { mode } = useHeadLines(slot)
    modes.push(mode)
    return createElement('div', { ref: (e: HTMLElement | null) => sized(e, () => 548) },
      createElement('span', { ref: (e: HTMLElement | null) => sized(e, () => 61) }),
      createElement('div', { ref: setSlot },
        createElement('div', null,
          createElement('div', { 'data-head-views': '' }, createElement('ul', { role: 'tablist' }, createElement('li', { ref: (e: HTMLElement | null) => sized(e, () => 500) }))),
          createElement('div', { 'data-head-tools': '' }, createElement('span', { ref: (e: HTMLElement | null) => sized(e, () => (modes.at(-1) === 'up' ? 230 : 64)) })))),
      createElement('span', { ref: (e: HTMLElement | null) => sized(e, () => 367) }))
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Bar)))
  for (let i = 0; i < 4; i++) act(() => fire.at(-1)!())
  const settled = modes.at(-1)
  const drawn = modes.length
  for (let i = 0; i < 6; i++) act(() => fire.at(-1)!())
  expect(settled).toBe('stack')
  expect(modes.length).toBe(drawn)
  act(() => root.unmount())
})

it('counts the page\'s name when "Explain this page" stands between it and the views', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const sized = (el: HTMLElement | null, width: number) => {
    if (!el) return
    el.getBoundingClientRect = () => ({ left: 0, right: width, width }) as DOMRect
    Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => width })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => width })
  }
  let mode = ''
  function Bar({ note }: { note: boolean }) {
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    mode = useHeadLines(slot).mode
    return createElement('div', { style: { padding: 0 }, ref: (e: HTMLElement | null) => sized(e, 1180) },
      createElement('nav', { ref: (e: HTMLElement | null) => sized(e, 260) }),
      note ? createElement('button', { key: 'note', ref: (e: HTMLElement | null) => sized(e, 130) }) : null,
      createElement('div', { key: 'slot', ref: setSlot },
        createElement('div', null,
          createElement('div', { 'data-head-views': '' }, createElement('ul', { role: 'tablist' }, createElement('li', { ref: (e: HTMLElement | null) => sized(e, 640) }))))),
      createElement('span', { key: 'frame', ref: (e: HTMLElement | null) => sized(e, 200) }))
  }
  // In the document: out of it, a row has no padding to read.
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(createElement(Bar, { note: false })))
  expect(mode).toBe('one')
  act(() => root.unmount())
  const again = createRoot(document.body.appendChild(document.createElement('div')))
  // 260 + 130 + 640 + 200 and the gaps do not fit in 1180: the views take the next line, none is cut.
  act(() => again.render(createElement(Bar, { note: true })))
  expect(mode).toBe('two')
  act(() => again.unmount())
})
