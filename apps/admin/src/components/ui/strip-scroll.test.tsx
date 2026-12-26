/**
 * @vitest-environment jsdom
 *
 * Walk r9 #47 + NEW 8 (2026-12-11): at 390 px the tab strips on /fixes ("Progres"), /portfolio
 * ("User activit") and /ci ("Settin") still looked cut off. Both tab components had r8's 1.5rem
 * right fade, and it read as a word cut off. Every strip that scrolls now shares one behaviour
 * (lib/useEdgeFade + ui/strip-scroll): a fade AND an arrow at each edge with more past it, and the
 * chosen tab scrolled into view, in SegmentedControl tabs, SegmentedControl scrollable segments
 * and TabbedSubNav alike. The static checks keep a strip from rolling its own fade again.
 */
import { act } from 'react'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './forms'
import { TabbedSubNav } from '../TabbedSubNav'
import { edgeFadeClass } from '../../lib/useEdgeFade'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TABS = [
  { id: 'queue', label: 'Queue' },
  { id: 'attempts', label: 'All attempts' },
  { id: 'prs', label: 'Pull requests' },
  { id: 'pipeline', label: 'Progress' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'holds', label: 'Holds' },
] as const

const isStrip = (el: HTMLElement) => el.getAttribute('role') === 'tablist' || el.hasAttribute('data-more') || el.className.includes('overflow-x-auto')

/** Each strip is 300 px wide; its items are 100 px each, laid out from x = 0 (so `width` px of content). */
function stubLayout(width: number) {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isStrip(this) ? width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isStrip(this) ? 300 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (isStrip(this)) return { left: 0, right: 300, top: 0, bottom: 40, width: 300, height: 40 } as DOMRect
    // A tab: its <li> (TabbedSubNav) or itself (SegmentedControl) is the strip's child.
    const item = this.parentElement?.getAttribute('role') === 'presentation' ? this.parentElement : this
    const strip = item.parentElement
    const i = [...(strip?.children ?? [])].indexOf(item)
    const left = i * 100 - (strip?.scrollLeft ?? 0)
    return { left, right: left + 100, top: 0, bottom: 40, width: 100, height: 40 } as DOMRect
  })
}

let root: Root | null = null
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
  vi.restoreAllMocks()
})

const arrow = (side: 'left' | 'right') => host.querySelector<HTMLButtonElement>(`[data-strip-arrow="${side}"]`)

describe('the edge fade', () => {
  it('fades each edge that has more past it, and none when everything is in view', () => {
    expect(edgeFadeClass(false, true)).toContain('mask-image')
    expect(edgeFadeClass(false, true)).toContain('transparent)')
    expect(edgeFadeClass(true, false)).toMatch(/^\[mask-image:linear-gradient\(to_right,transparent,/)
    expect(edgeFadeClass(true, true)).toMatch(/transparent,black_2rem,black_calc\(100%-2rem\),transparent/)
    expect(edgeFadeClass(false, false)).toBe('')
  })
})

describe('SegmentedControl tabs on a 390 px screen', () => {
  function render(value: (typeof TABS)[number]['id'], width = 600) {
    stubLayout(width)
    act(() => {
      root!.render(<SegmentedControl appearance="tabs" value={value} options={TABS} onChange={vi.fn()} ariaLabel="Fixes views" className="self-start" />)
    })
    return host.querySelector<HTMLElement>('[role="tablist"]')!
  }

  it('shows an arrow over the right edge while tabs sit past it, not a fade alone', () => {
    const strip = render('queue')
    expect(strip.dataset.more).toBe('true')
    expect(strip.className).toContain('mask-image')
    const right = arrow('right')!
    expect(right).not.toBeNull()
    // Pointer-only: keyboard users move through the tabs themselves.
    expect(right.getAttribute('aria-hidden')).toBe('true')
    expect(right.tabIndex).toBe(-1)
    expect(arrow('left')).toBeNull()
  })

  it('the arrow scrolls the strip, never the page', () => {
    const strip = render('queue')
    const scrollBy = vi.fn()
    strip.scrollBy = scrollBy as unknown as typeof strip.scrollBy
    act(() => arrow('right')!.click())
    expect(scrollBy).toHaveBeenCalledWith({ left: 210, behavior: 'smooth' })
  })

  it('a strip opened on its last tab marks the left edge instead', () => {
    const strip = render('holds')
    expect(strip.scrollLeft).toBe(300)
    act(() => strip.dispatchEvent(new Event('scroll')))
    expect(arrow('left')).not.toBeNull()
    expect(arrow('right')).toBeNull()
    expect(strip.className).toContain('mask-image:linear-gradient(to_right,transparent,')
  })

  it('brings a middle tab clear of both arrows, not just to the edge under one', () => {
    // "Progress" spans 300–400 in a 300 px strip: 100 px brings it to the edge, 32 more past the arrow.
    expect(render('pipeline').scrollLeft).toBe(132)
  })

  it('brings the chosen tab back when the tabs grow, until the person scrolls the strip', () => {
    const watched: { run: () => void; off: boolean }[] = []
    vi.stubGlobal('ResizeObserver', class {
      me: { run: () => void; off: boolean }
      constructor(run: () => void) {
        this.me = { run, off: false }
        watched.push(this.me)
      }
      observe() {}
      disconnect() {
        this.me.off = true
      }
    })
    const grow = () => act(() => watched.filter((w) => !w.off).forEach((w) => w.run()))
    const strip = render('pipeline')
    strip.scrollLeft = 0
    grow()
    expect(strip.scrollLeft).toBe(132)
    strip.dispatchEvent(new Event('wheel', { bubbles: true }))
    strip.scrollLeft = 0
    grow()
    expect(strip.scrollLeft).toBe(0)
    vi.unstubAllGlobals()
  })

  it('no arrow and no fade when every tab fits', () => {
    const strip = render('queue', 300)
    expect(arrow('right')).toBeNull()
    expect(arrow('left')).toBeNull()
    expect(strip.className).not.toContain('mask-image')
  })

  it('layout classes go on the frame, which can shrink (min-w-0) but never pass its column', () => {
    render('queue')
    const frame = host.querySelector<HTMLElement>('[data-strip-frame]')!
    expect(frame.className).toContain('self-start')
    expect(frame.className).toContain('min-w-0')
    expect(frame.className).toContain('max-w-full')
    expect(frame.className).toContain('relative')
  })
})

describe('SegmentedControl scrollable segments', () => {
  it('get the same arrow and fade (they had a raw scroll box)', () => {
    stubLayout(600)
    act(() => {
      root!.render(<SegmentedControl value="queue" options={TABS} onChange={vi.fn()} ariaLabel="Status" scrollable />)
    })
    const strip = host.querySelector<HTMLElement>('[data-more]')!
    expect(strip.className).toContain('overflow-x-auto')
    expect(strip.className).toContain('mask-image')
    expect(arrow('right')).not.toBeNull()
  })
})

describe('TabbedSubNav (/ci) on a 390 px screen', () => {
  function render(path: string) {
    stubLayout(400)
    const tabs = [
      { to: '/ci', label: 'Now', match: (l: { search: string }) => !l.search.includes('view=') },
      { to: '/ci?view=machines', label: 'Machines', match: (l: { search: string }) => l.search.includes('view=machines') },
      { to: '/ci?view=cost', label: 'Speed and cost', match: (l: { search: string }) => l.search.includes('view=cost') },
      { to: '/ci?view=settings', label: 'Settings', match: (l: { search: string }) => l.search.includes('view=settings') },
    ]
    act(() => {
      root!.render(
        <MemoryRouter initialEntries={[path]}>
          <TabbedSubNav ariaLabel="CI runners views" tabs={tabs} />
        </MemoryRouter>,
      )
    })
    return host.querySelector<HTMLElement>('[role="tablist"]')!
  }

  it('shows the arrow while Settings sits past the edge', () => {
    const strip = render('/ci')
    expect(strip.dataset.more).toBe('true')
    expect(arrow('right')).not.toBeNull()
  })

  it('opens /ci?view=settings with Settings scrolled into view', () => {
    const strip = render('/ci?view=settings')
    // Settings spans 300–400 in a 300 px strip: the strip scrolls 100 px, the page not at all.
    expect(strip.scrollLeft).toBe(100)
  })
})

/** Every non-test source file under apps/admin/src. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

describe('one overflow behaviour (static)', () => {
  const src = join(__dirname, '..', '..')
  const files = sourceFiles(src).map((p) => ({ rel: relative(src, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }))

  it('no strip rolls its own edge mask: the fades live in lib/useEdgeFade only', () => {
    const own = files.filter((f) => f.rel !== 'lib/useEdgeFade.ts' && /\[mask-image:/.test(f.text)).map((f) => f.rel)
    expect(own).toEqual([])
  })

  it('a tablist is drawn only by the shared tab components (or wraps, never scrolls)', () => {
    const tablists = files.filter((f) => /role="tablist"/.test(f.text)).map((f) => f.rel).sort()
    // ActivityDrawer's filter row wraps (flex-wrap), so it has nothing past its edge.
    expect(tablists).toEqual(['components/ActivityDrawer.tsx', 'components/TabbedSubNav.tsx', 'components/ui/forms.tsx'])
    const roleTab = files.filter((f) => /role="tab"/.test(f.text) && !/role="tablist"/.test(f.text)).map((f) => f.rel)
    // lib files only name the role in rules (labelInName, overlayRules), they draw nothing.
    expect(roleTab.filter((p) => !p.startsWith('lib/'))).toEqual([])
  })

  it('useEdgeFade is used by the strip components (and the Explore lanes), not hand-wired per page', () => {
    const users = files.filter((f) => f.rel !== 'lib/useEdgeFade.ts' && /\buseEdgeFade\b/.test(f.text)).map((f) => f.rel).sort()
    expect(users).toEqual(['components/TabbedSubNav.tsx', 'components/explore/ExploreLayerLane.tsx', 'components/ui/forms.tsx', 'components/ui/strip-scroll.tsx'])
  })
})
