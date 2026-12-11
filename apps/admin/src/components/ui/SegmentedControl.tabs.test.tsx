/**
 * @vitest-environment jsdom
 *
 * Walk r8 #47: at 390 px the Fixes tabs (SegmentedControl appearance="tabs") stopped at
 * "Progress" with no hint that the strip scrolls. TabbedSubNav had the edge fade; this
 * appearance did not. It now fades the right edge while tabs sit past it, and brings the
 * chosen tab into the strip's view.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './forms'

const TABS = [
  { id: 'queue', label: 'Queue' },
  { id: 'attempts', label: 'All attempts' },
  { id: 'prs', label: 'Pull requests' },
  { id: 'pipeline', label: 'Progress' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'holds', label: 'Holds' },
] as const

let root: Root | null = null
let container: HTMLDivElement

function render(value: (typeof TABS)[number]['id']) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root!.render(<SegmentedControl appearance="tabs" value={value} options={TABS} onChange={vi.fn()} ariaLabel="Fixes views" />)
  })
  return container.querySelector<HTMLElement>('[role="tablist"]')!
}

/** A 300 px strip holding 600 px of tabs, each 100 px wide, laid out from x = 0. */
function stubLayout() {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'tablist' ? 600 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'tablist' ? 300 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'tablist') return { left: 0, right: 300, top: 0, bottom: 40, width: 300, height: 40 } as DOMRect
    const tabs = [...(this.parentElement?.children ?? [])]
    const i = tabs.indexOf(this)
    const scroll = this.parentElement?.scrollLeft ?? 0
    const left = i * 100 - scroll
    return { left, right: left + 100, top: 0, bottom: 40, width: 100, height: 40 } as DOMRect
  })
}

describe('SegmentedControl tabs on a narrow screen', () => {
  beforeEach(stubLayout)
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('fades the right edge while more tabs sit past it', () => {
    const strip = render('queue')
    expect(strip.dataset.more).toBe('true')
    expect(strip.className).toContain('mask-image')
  })

  it('brings the chosen tab into view, scrolling the strip only', () => {
    const strip = render('holds')
    // Holds spans 500–600; the strip shows 300 px, so it scrolls to 300.
    expect(strip.scrollLeft).toBe(300)
  })

  it('leaves the strip alone when the chosen tab is already in view', () => {
    const strip = render('attempts')
    expect(strip.scrollLeft).toBe(0)
  })
})
