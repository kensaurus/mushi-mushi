/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/guide/PageNote.test.tsx
 * PURPOSE: Kenji's note says what a page is, when to come and how things stand, only from what is known,
 *          and stays away once put away (ADR 0166).
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ ctx: null as { route: string; summary?: string; about?: string } | null, empty: false, phone: false }))
vi.mock('../../lib/phone', async (importOriginal) => ({ ...(await importOriginal<object>()), usePhone: () => state.phone }))
vi.mock('../../lib/pageContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageContext: () => state.ctx }))
vi.mock('../../lib/pageHelpContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageIsEmpty: () => state.empty }))

import type { BugCounts } from '../../lib/bugCounts'
import { JOURNEY_STEPS, NAV_REGISTRY, navParentOf, type JourneyStepId } from '../../lib/navRegistry'
import { hasGround, resetPageNotes } from '../../lib/pageNotes'
import { PageNote, PageNoteBack, SAYS_NOW, stateLine } from './PageNote'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  resetPageNotes()
  state.ctx = null
  state.empty = false
  state.phone = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const WAY: BugCounts = { open: 3, fixing: 0, live: 8, confirmed: 0, days: 30 }
function at(path: string, way: BugCounts | null = WAY, appName: string | null = null): void {
  act(() => root.render(<MemoryRouter key={path} initialEntries={[path]}><PageNoteBack /><PageNote way={way} appName={appName} /></MemoryRouter>))
}
const line = () => container.querySelector('[data-testid="step-line"]')
const dark = () => [...container.querySelectorAll('[data-testid="step-line"] [aria-current="step"]')].map((a) => a.textContent!.trim())
const note = () => container.querySelector('[data-testid="page-note"]')
const back = () => container.querySelector<HTMLButtonElement>('[data-testid="page-note-back"]')

describe('PageNote', () => {
  it('says what the page is and when to come, for every page of the five steps', () => {
    for (const e of NAV_REGISTRY.filter((x) => x.when && !x.superAdmin && x.inSidebar !== false && !hasGround(x.path.split('?')[0]!, x.path.split('?')[1] ?? ''))) {
      at(e.path)
      expect(note()?.textContent, e.path).toContain(e.paletteDescription)
      expect(note()?.textContent, e.path).toContain('Come here when:')
    }
  })

  it('says what a tab is for, not what the page around it is for (walk of 2026-12-27)', () => {
    // Every tab of All apps said "All your apps side by side", also the two that are about one app.
    at('/portfolio?view=users')
    expect(note()?.textContent).toContain('How many people use this app')
    at('/fixes?view=prs&project=p1')
    expect(note()?.textContent).toContain('pull request in your GitHub repo')
    at('/team?view=storage')
    expect(note()?.textContent).toContain('Screenshots fill your storage'.toLowerCase().slice(1))
  })

  it('stands on the set-up pages too, except where Kenji already guides the page itself', () => {
    const settings = NAV_REGISTRY.filter((x) => navParentOf(x) === 'settings' && x.inSidebar !== false && !x.superAdmin && !x.path.includes('?'))
    expect(settings.filter((x) => !x.when).map((x) => x.path).sort()).toEqual(['/connect', '/onboarding'])
  })

  it('says how things stand only from the line this page published', () => {
    state.ctx = { route: '/signals', summary: '12 bugs, 3 need you' }
    at('/signals')
    expect(container.querySelector('[data-testid="page-note-now"]')!.textContent).toBe('Right now: 12 bugs, 3 need you')
    // The last page's line is not this page's.
    at('/lessons')
    expect(container.querySelector('[data-testid="page-note-now"]')).toBeNull()
  })

  it('keeps the line of a page that will say how things stand, and no empty line anywhere else', () => {
    // Screens had an empty line over the page, and used less than half of its width by the layout check (2026-12-27).
    const line = () => container.querySelector('[data-testid="page-note-now-line"]')
    at('/signals')
    expect(line()).not.toBeNull()
    for (const p of ['/screens', '/reports', '/releases', '/integrations/config', '/projects']) {
      at(p)
      expect(note(), p).not.toBeNull()
      expect(line(), p).toBeNull()
    }
  })

  it('knows every page that says how things stand', () => {
    const files = import.meta.glob('../../{pages,components}/**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const noted = new Set(NAV_REGISTRY.filter((e) => e.when).map((e) => e.path.split('?')[0]))
    const says = new Set<string>()
    for (const [file, src] of Object.entries(files)) {
      if (file.includes('.test.')) continue
      for (const call of src.split('usePublishPageContext(').slice(1)) {
        const body = call.split('\n').slice(0, 22).join('\n')
        const route = /route: '([^']+)'/.exec(body)?.[1]
        if (route && noted.has(route) && /^\s+summary\b/m.test(body)) says.add(route)
      }
    }
    // Voice has a line only while a bug waits for a yes: its note stays short.
    says.delete('/voice')
    // The step line says it there, and the page itself says the rest (ADR 0176).
    for (const p of ['/dashboard', '/explore', '/fixes', '/graph', '/releases', '/reports']) expect(says.delete(p), p).toBe(true)
    expect([...SAYS_NOW].sort()).toEqual([...says].sort())
  })

  it('leaves the state out while a page loads or could not load', () => {
    for (const s of ['Loading bugs…', 'Bugs could not be read', "Couldn't load", '', '  ', null, undefined]) expect(stateLine(s), String(s)).toBeNull()
    expect(stateLine(' 3 open ')).toBe('3 open')
  })

  it('does not call a list of topics the state', () => {
    // Settings said "Right now: Bug alerts, error tracking, your database link …" (2026-12-27).
    state.ctx = { route: '/settings', about: 'Bug alerts, error tracking and limits' }
    at('/settings')
    expect(note()).not.toBeNull()
    expect(container.querySelector('[data-testid="page-note-now"]')).toBeNull()
  })

  it('no page publishes its description as its state', () => {
    const pages = import.meta.glob('../../pages/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const wrong = Object.entries(pages).filter(([f, src]) => !f.includes('.test.') && /^\s+summary: (\w+Meta\.description|\w*DESCRIPTIONS\b)/m.test(src)).map(([f]) => f)
    expect(wrong).toEqual([])
  })

  it('goes away for this page only, stays away, and comes back from beside the name', () => {
    at('/reports')
    act(() => (note()!.querySelector('button') as HTMLButtonElement).click())
    expect(note()).toBeNull()
    resetPageNotes() // a reload
    at('/reports')
    expect(note()).toBeNull()
    act(() => back()!.click())
    expect(note()).not.toBeNull()
    expect(back()).toBeNull()
    at('/signals')
    expect(note()).not.toBeNull()
  })

  it('leaves the three pages that begin with the ground alone (ADR 0168), and only their first view', () => {
    for (const p of ['/dashboard', '/fixes', '/fixes?view=queue&bug=1', '/portfolio?tab=apps']) {
      at(p)
      expect(note(), p).toBeNull()
      expect(back(), p).toBeNull()
    }
    expect([['/fixes', '?view=timeline'], ['/portfolio', '?tab=spend'], ['/reports', ''], ['/fixes/1', '']].map(([p, q]) => hasGround(p!, q!))).toEqual([false, false, false, false])
  })

  it('comes without the figure on an empty page, where he already stands', () => {
    at('/reports')
    expect(note()!.querySelector('img, svg')).not.toBeNull()
    state.empty = true
    at('/reports?x=1')
    expect(note()!.querySelector('img, svg')).toBeNull()
  })

  it('names no page to somebody who may not know it is there, and says nothing on one bug', () => {
    for (const p of ['/users', '/reports/r1', '/nowhere']) {
      at(p)
      expect(note(), p).toBeNull()
    }
  })
})

describe('the way of a bug, on the pages of the five steps (ADR 0176)', () => {
  const pages = NAV_REGISTRY.filter((e) => e.when && !e.superAdmin && e.inSidebar !== false)

  it('stands once on every page of a step and on no other', () => {
    for (const e of pages) {
      at(e.path)
      const inStep = JOURNEY_STEPS.includes(navParentOf(e) as JourneyStepId)
      expect(container.querySelectorAll('[data-testid="step-line"]').length, e.path).toBe(inStep ? 1 : 0)
    }
  })

  it('reads as the four numbers of Home, each opening the bugs it counts', () => {
    at('/reports')
    expect([...line()!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['3 open bugs→', '0 being fixed→', '8 live, not tried yet→', '0 confirmed, last 30 days'])
    expect([...line()!.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/reports?status=open', '/reports?status=fixing', '/reports?status=fixed', '/reports?status=verified'])
    // The arrows and dots are drawn; the name of the list and "you are here" are for a screen reader.
    expect(line()!.getAttribute('aria-label')).toBe('Where your bugs are')
    expect([...line()!.querySelectorAll('li > span')].every((s) => s.getAttribute('aria-hidden') === 'true')).toBe(true)
  })

  it('marks the one you are on', () => {
    for (const [p, words] of [['/reports', ['3 open bugs']], ['/reports?status=fixed', ['8 live, not tried yet']], ['/fixes', ['0 being fixed']], ['/releases', ['8 live, not tried yet']], ['/security', []]] as const) {
      at(p)
      expect(dark(), p).toEqual(words)
    }
  })

  it('stays on a phone, under the picture on Fixes and when the note is put away', () => {
    at('/fixes')
    expect(note()).toBeNull()
    expect(line()).not.toBeNull()
    at('/reports')
    act(() => (note()!.querySelector('button') as HTMLButtonElement).click())
    expect(note()).toBeNull()
    expect(line()).not.toBeNull()
    state.phone = true
    at('/releases')
    expect(note()).toBeNull()
    expect(line()).not.toBeNull()
  })

  it('says what it does not know, and keeps its place while it counts', () => {
    at('/reports', null)
    expect(line()!.textContent).toBe('')
    expect(line()!.className).toContain('min-h-6')
    at('/reports', { ...WAY, live: null })
    expect(line()!.textContent).toContain('live, not tried yet: not counted')
    at('/reports', { open: null, fixing: null, live: null, confirmed: null, days: null })
    expect(line()!.textContent).toBe('Your bugs could not be counted just now.')
  })

  it('names the app where the page shows all of them, and says one bug as one', () => {
    at('/reports', { ...WAY, open: 1 }, 'Shop')
    expect(line()!.textContent).toMatch(/^Shop:1 open bug→/)
  })
})
