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
    // The phone's two steps are its frame (ADR 0158), also held sideways, where sm: would win.
    expect(padding(PAGE_SHELL_CLASS.fluid)).toEqual(padding(PAGE_SHELL_CLASS.standard))
    expect(padding(PAGE_SHELL_CLASS.standard)).toEqual(['px-4', 'sm:px-5', 'xl:px-6', 'py-4', 'phone:px-4', 'phone:pt-2'])
  })
})

describe('the frame of a page (ADR 0153)', () => {
  it('gives the whole window to the lists with a pane, and to nothing else', () => {
    for (const path of ['/reports', '/reports/', '/reports/abc', '/signals', '/sign-offs', '/sign-offs/', '/screens', '/anti-gaming', '/qa-coverage', '/first-user-test', '/content', '/recipe', '/fullstack-audit']) expect(pageFrameForPath(path), path).toBe('panes')
    expect(pageFrameForPath('/security', '?project=a&finding=b')).toBe('panes')
    expect(pageFrameForPath('/security', '?view=ai')).toBe('page')
    for (const search of ['', '?item=drift', '?view=tokens']) expect(pageFrameForPath('/design', search), search).toBe('panes')
    expect(pageFrameForPath('/design', '?view=directions')).toBe('page')
    // User stories: its lists, also under the addresses they had before; the drafting and the map file are pages.
    for (const search of ['', '?tab=tree', '?tab=gates', '?tab=drift', '?action=a']) expect(pageFrameForPath('/inventory', search), search).toBe('panes')
    for (const search of ['?tab=discovery&map=1', '?tab=yaml']) expect(pageFrameForPath('/inventory', search), search).toBe('page')
    for (const path of ['/', '/settings', '/signals/abc', '/reports/abc/more', '/reporters']) expect(pageFrameForPath(path), path).toBe('page')
    // Fixes: the queue fills the window; its other views are padded pages.
    expect(pageFrameForPath('/notifications', '?tab=inbox')).toBe('panes')
    expect(pageFrameForPath('/notifications')).toBe('page')
    for (const search of ['', '?view=queue', '?project=x&bug=y']) expect(pageFrameForPath('/fixes', search), search).toBe('panes')
    // Similar bugs: the map is a page; the old links to hotspots and regressions lead to the groups.
    for (const search of ['', '?group=x', '?view=fragile', '?view=regressions', '?tab=overview']) expect(pageFrameForPath('/graph', search), search).toBe('panes')
    for (const tab of ['map', 'explore']) expect(pageFrameForPath('/graph', `?tab=${tab}`), tab).toBe('page')
    for (const view of ['attempts', 'prs', 'pipeline', 'timeline']) expect(pageFrameForPath('/fixes', `?view=${view}`), view).toBe('page')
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
