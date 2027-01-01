/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/nav/NeedsYouBox.test.tsx
 * PURPOSE: "Needs you" in the menu: one strong row, four at most, and "nothing" only when it is true.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { NeedsSummary } from '../../lib/needsYouStore'
import { NeedsYouBox } from './NeedsYouBox'

const need = (i: number) => ({ id: `n${i}`, count: i, words: 'bugs need you', to: `/fixes?n=${i}` })
function draw(over: Partial<NeedsSummary> | null, appName: string | null = null): HTMLElement {
  const host = document.createElement('div')
  const summary = over && { needs: [], unread: false, partial: false, securityOpen: 0, ...over }
  host.innerHTML = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(NeedsYouBox, { needs: { summary, way: null, retry: () => {} }, projectId: 'p', appName, onNavigate: () => {} })))
  return host
}
const lines = (h: HTMLElement) => [...h.querySelectorAll('li, .needs-more, .needs-line')].map((e) => e.textContent)

describe('NeedsYouBox', () => {
  it('one thing: its number, its words, and the page where it is done', () => {
    const h = draw({ needs: [need(3)] })
    expect(lines(h)).toEqual(['3 bugs need you'])
    expect(h.querySelector('a')!.getAttribute('href')).toBe('/fixes?n=3')
    expect(h.querySelector('section')!.getAttribute('aria-labelledby')).toBe(h.querySelector('h2')!.id)
  })

  it('more than four: the first four in their order, the rest counted, and only the first is strong', () => {
    const h = draw({ needs: [1, 2, 3, 4, 5, 6].map(need) })
    expect(lines(h)).toEqual(['1 bugs need you', '2 bugs need you', '3 bugs need you', '4 bugs need you', 'and 2 more'])
    expect(h.querySelector('.needs-more')!.getAttribute('href')).toBe('/dashboard')
    expect([...h.querySelectorAll('.needs-row')].map((r) => r.hasAttribute('data-first'))).toEqual([true, false, false, false])
  })

  it('nothing waits: one quiet line', () => {
    expect(lines(draw({}))).toEqual(['Nothing needs you'])
    expect(lines(draw({ securityOpen: 2 }))).toEqual(['Nothing to press. 2 security findings are being handled.'])
  })

  // A failed read, a part that failed and a read still out: three ways to claim "nothing" falsely.
  it('never says nothing over an answer it does not have', () => {
    for (const s of [null, { unread: true }, { partial: true }]) expect(draw(s).textContent, JSON.stringify(s)).not.toContain('Nothing needs you')
    expect(draw(null).textContent).toContain('Checking')
    expect(draw({ unread: true }).textContent).toContain('Could not be read just now.')
    expect(lines(draw({ partial: true, needs: [need(1)] }))).toEqual(['1 bugs need you', 'Some checks did not answer. Try again'])
    expect(draw({ unread: true }).querySelector('button')!.textContent).toBe('Try again')
  })

  it('names the app while the pages show every app', () => {
    expect(draw({}, 'Bake Shop').querySelector('h2')!.textContent).toBe('Needs you in Bake Shop')
  })
})
