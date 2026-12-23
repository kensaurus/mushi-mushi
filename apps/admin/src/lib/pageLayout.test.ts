import { describe, expect, it } from 'vitest'
import { CARD_GRID, PAGE_SHELL_CLASS, pageFrameForPath, pageLayoutWidthForPath, TESTER_SHELL_CLASS } from './pageLayout'

/** The padding and cap classes of a shell class, without its transition. */
const tokens = (cls: string) => cls.split(/\s+/).filter((t) => !t.startsWith('motion-'))
const padding = (cls: string) => tokens(cls).filter((t) => /^(?:[a-z0-9]+:)?p[xytblr]?-/.test(t))

// ADR 0125 (owner, 2026-12-05): "some of the UI/UX is laid out properly like CI runners, but why
// are some weird like Checks?" Only /ci had the full-width shell; every other page sat in an
// 80rem centred column with wider padding.
describe('the one page width (ADR 0125)', () => {
  it('gives every console page the same shell, /ci and /checks included', () => {
    for (const path of ['/ci', '/checks', '/security', '/fixes', '/settings', '/connect', '/', '/reports/abc', '/cinema']) {
      expect(pageLayoutWidthForPath(path)).toBe('standard')
    }
  })

  it('keeps canvases uncapped, prefix matches included', () => {
    expect(pageLayoutWidthForPath('/explore')).toBe('fluid')
    expect(pageLayoutWidthForPath('/explore/graph')).toBe('fluid')
    expect(pageLayoutWidthForPath('/graph')).toBe('fluid')
  })

  it("is /ci's full content width: a 160rem cap for ultrawide screens only, never the old 80rem column", () => {
    expect(PAGE_SHELL_CLASS.standard).toContain('max-w-[min(100%,160rem)]')
    expect(PAGE_SHELL_CLASS.standard).not.toContain('80rem')
    expect(PAGE_SHELL_CLASS.fluid).toContain('max-w-none')
  })

  it('pads every width the same, so every page starts at the same x and y', () => {
    expect(padding(PAGE_SHELL_CLASS.fluid)).toEqual(padding(PAGE_SHELL_CLASS.standard))
    expect(padding(PAGE_SHELL_CLASS.standard)).toEqual(['px-4', 'sm:px-5', 'xl:px-6', 'py-4'])
  })
})

describe('the frame of a page (ADR 0153)', () => {
  it('gives the whole window to Bugs and an open bug, and to nothing else', () => {
    for (const path of ['/reports', '/reports/', '/reports/abc']) expect(pageFrameForPath(path), path).toBe('panes')
    for (const path of ['/', '/fixes', '/signals', '/settings', '/reports/abc/more', '/reporters']) expect(pageFrameForPath(path), path).toBe('page')
  })
})

describe('the tester portal (ADR 0125)', () => {
  it('keeps its own 80rem column: it is not the console', () => {
    expect(TESTER_SHELL_CLASS).toContain('max-w-[min(100%,80rem)]')
  })
})

describe('the card grid (ADR 0125)', () => {
  it('is one template: 1, then 2 from @xl, then 3 from @4xl, with one gutter', () => {
    expect(CARD_GRID).toBe('grid grid-cols-1 gap-x-4 gap-y-2 @xl:grid-cols-2 @4xl:grid-cols-3')
  })
})
