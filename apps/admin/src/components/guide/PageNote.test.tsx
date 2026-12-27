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

const state = vi.hoisted(() => ({ ctx: null as { route: string; summary?: string; about?: string; lead?: PageLead | null } | null, empty: false }))
vi.mock('../../lib/pageContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageContext: () => state.ctx }))
vi.mock('../../lib/pageHelpContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageIsEmpty: () => state.empty }))

import { NAV_REGISTRY, navParentOf } from '../../lib/navRegistry'
import type { PageLead } from '../../lib/pageContext'
import { PageNoteFrame, resetPageNotes, speaksFirst, useKenjiSpeaks } from '../../lib/pageNotes'
import { PageNote, PageNoteBack, SAYS_NOW, stateLine } from './PageNote'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  resetPageNotes()
  state.ctx = null
  state.empty = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function at(path: string): void {
  act(() => root.render(<MemoryRouter key={path} initialEntries={[path]}><PageNoteBack /><PageNote /></MemoryRouter>))
}
const note = () => container.querySelector('[data-testid="page-note"]')
const back = () => container.querySelector<HTMLButtonElement>('[data-testid="page-note-back"]')

describe('PageNote', () => {
  it('says what the page is and when to come, for every page of the five steps', () => {
    for (const e of NAV_REGISTRY.filter((x) => x.when && !x.superAdmin && x.inSidebar !== false)) {
      at(e.path)
      expect(note()?.textContent, e.path).toContain(e.paletteDescription)
      expect(note()?.textContent, e.path).toContain('Come here when:')
    }
  })

  it('stands on the set-up pages too, except where Kenji already guides the page itself', () => {
    const settings = NAV_REGISTRY.filter((x) => navParentOf(x) === 'settings' && x.inSidebar !== false && !x.superAdmin && !x.path.includes('?'))
    expect(settings.filter((x) => !x.when).map((x) => x.path).sort()).toEqual(['/connect', '/onboarding'])
  })

  it('says how things stand only from the line this page published', () => {
    state.ctx = { route: '/reports', summary: '12 bugs, 3 need you' }
    at('/reports')
    expect(container.querySelector('[data-testid="page-note-now"]')!.textContent).toBe('Right now: 12 bugs, 3 need you')
    // The last page's line is not this page's.
    at('/lessons')
    expect(container.querySelector('[data-testid="page-note-now"]')).toBeNull()
  })

  it('keeps the line of a page that will say how things stand, and no empty line anywhere else', () => {
    // Screens had an empty line over the page, and used less than half of its width by the layout check (2026-12-27).
    const line = () => container.querySelector('[data-testid="page-note-now-line"]')
    at('/reports')
    expect(line()).not.toBeNull()
    for (const p of ['/screens', '/integrations/config', '/projects']) {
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
    at('/fixes')
    expect(note()).not.toBeNull()
  })

  describe('speaks first (ADR 0167)', () => {
    const lead: PageLead = { headline: 'One bug waits for your decision.', facts: '3 fixes shipped.', action: { label: 'Read the evidence', to: '/reports/r1', projectId: 'p1' } }
    const said = () => container.querySelector('[data-testid="page-note-lead"]')

    it('says what to do once, large, with the facts, what the page is for and its one filled button', () => {
      state.ctx = { route: '/fixes', summary: '1 bug needs you.', lead }
      at('/fixes')
      expect(said()!.querySelector('h2')!.textContent).toBe('One bug waits for your decision.')
      expect(said()!.textContent).toContain('3 fixes shipped.')
      expect(said()!.textContent).toContain('Fixes: every repair in one list')
      expect(note()!.textContent).not.toContain('Right now:')
      const button = said()!.querySelector('a')!
      expect([button.textContent, button.getAttribute('href'), button.dataset.buttonStrength]).toEqual(['Read the evidence', '/reports/r1', 'main'])
    })

    it('has no button when there is nothing to do', () => {
      state.ctx = { route: '/fixes', lead: { headline: 'Nothing needs you right now.' } }
      at('/fixes')
      expect(said()!.querySelector('a')).toBeNull()
    })

    it('only says what the page is for while it is read, when it failed, and with another page\'s words', () => {
      for (const ctx of [null, { route: '/fixes', lead: null }, { route: '/dashboard', lead }]) {
        state.ctx = ctx
        at('/fixes')
        expect(said()).toBeNull()
        expect(note()!.textContent).toContain('Come here when:')
      }
    })

    it('is for the first view of three pages', () => {
      expect([['/dashboard', ''], ['/fixes', ''], ['/fixes', '?view=queue&bug=1'], ['/portfolio', '?tab=apps']].map(([p, s]) => speaksFirst(p!, s!))).toEqual([true, true, true, true])
      expect([['/fixes', '?view=timeline'], ['/portfolio', '?view=apps'], ['/portfolio', '?tab=spend'], ['/reports', ''], ['/fixes/1', '']].map(([p, s]) => speaksFirst(p!, s!))).toEqual([false, false, false, false, false])
      state.ctx = { route: '/reports', lead }
      at('/reports')
      expect(said()).toBeNull()
    })

    it('a page hands him its first task only where he stands: in the frame, and not put away', () => {
      let speaks: boolean | null = null
      const Page = () => { speaks = useKenjiSpeaks(); return null }
      const draw = (framed: boolean) => act(() => root.render(<MemoryRouter initialEntries={['/fixes']}><PageNoteFrame value={framed}><PageNote /><Page /></PageNoteFrame></MemoryRouter>))
      draw(false)
      expect(speaks).toBe(false)
      draw(true)
      expect(speaks).toBe(true)
      act(() => ([...note()!.querySelectorAll('button')].find((b) => b.textContent === 'Hide') as HTMLButtonElement).click())
      expect(speaks).toBe(false)
    })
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
