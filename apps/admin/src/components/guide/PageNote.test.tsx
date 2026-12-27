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

const state = vi.hoisted(() => ({ ctx: null as { route: string; summary?: string } | null, empty: false }))
vi.mock('../../lib/pageContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageContext: () => state.ctx }))
vi.mock('../../lib/pageHelpContext', async (importOriginal) => ({ ...(await importOriginal<object>()), usePageIsEmpty: () => state.empty }))

import { NAV_REGISTRY } from '../../lib/navRegistry'
import { resetPageNotes } from '../../lib/pageNotes'
import { PageNote, PageNoteBack, stateLine } from './PageNote'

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

  it('says how things stand only from the line this page published', () => {
    state.ctx = { route: '/reports', summary: '12 bugs, 3 need you' }
    at('/reports')
    expect(container.querySelector('[data-testid="page-note-now"]')!.textContent).toBe('Right now: 12 bugs, 3 need you')
    // The last page's line is not this page's.
    at('/lessons')
    expect(container.querySelector('[data-testid="page-note-now"]')).toBeNull()
  })

  it('leaves the state out while a page loads or could not load', () => {
    for (const s of ['Loading bugs…', 'Bugs could not be read', "Couldn't load", '', '  ', null, undefined]) expect(stateLine(s), String(s)).toBeNull()
    expect(stateLine(' 3 open ')).toBe('3 open')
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
