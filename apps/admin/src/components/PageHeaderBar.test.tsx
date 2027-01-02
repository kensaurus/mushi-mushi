/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/PageHeaderBar.test.tsx
 * PURPOSE: The page's head is one line, and on a wide screen it stands in the frame's top bar, not in a
 *          second bar under it that says the page's name again.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PageHeadSlotProvider } from '../lib/pageHeadSlot'
import { PageHeaderBar } from './PageHeaderBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no matchMedia; a narrow window keeps the title's own scope.
beforeEach(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia
})

describe('PageHeaderBar in the top bar', () => {
  let bar: HTMLDivElement
  let page: HTMLDivElement
  let root: Root
  beforeEach(() => {
    bar = document.body.appendChild(document.createElement('div'))
    page = document.body.appendChild(document.createElement('div'))
    root = createRoot(page)
  })
  afterEach(() => {
    act(() => root.unmount())
    bar.remove()
    page.remove()
  })
  const head = (title: string, props: Record<string, unknown> = {}) => createElement(PageHeaderBar, { key: title, title, showCopyLink: false, ...props } as never)
  const render = (el: HTMLElement | null, ...heads: unknown[]) =>
    act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/dashboard'] }, createElement(PageHeadSlotProvider, { el, children: heads as never }))))
  const heads = (box: HTMLElement) => [...box.querySelectorAll('h2')].map((h) => h.textContent)

  it('stands in the bar with its views and actions, and leaves nothing in the page', () => {
    render(bar, head('Home', { strip: createElement('nav', null, 'Views'), children: createElement('button', null, 'Do it') }))
    // The breadcrumb in the same bar is the page's name and its heading: the head does not say it again.
    expect(bar.textContent).toBe('ViewsDo it')
    expect(bar.querySelector('h1, h2')).toBeNull()
    expect(page.childElementCount).toBe(0)
  })

  it('stays in the page without a bar: a phone, focus mode', () => {
    render(null, head('Home'), head('A part of it'))
    // No breadcrumb there: the page's own title is the first-level heading, and only that one.
    expect([...page.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Home'])
    expect(heads(page)).toEqual(['A part of it'])
  })

  it('without a bar, an open bug names the page while the list under it is away', () => {
    const at = document.createElement('div')
    at.id = 'open-bug-line'
    document.body.appendChild(at)
    render(null, head('Bugs', { away: true }), head('One bug', { toolbarSlotId: at.id }))
    expect([...page.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['One bug'])
    render(null, head('Bugs'), head('One bug', { toolbarSlotId: at.id }))
    expect([...page.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Bugs'])
    at.remove()
  })

  it('takes one head: a second one stays where it is written, and a head that is away gives its place back', () => {
    render(bar, head('Home'), head('A part of it'))
    expect([bar.childElementCount, heads(page)]).toEqual([1, ['A part of it']])
    render(bar, head('Home', { away: true }))
    expect(bar.childElementCount).toBe(0)
  })
})

// ADR 0078: one header, with the page's one-line purpose always shown.
describe('PageHeaderBar purpose line', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })
  const render = (props: Record<string, unknown>) =>
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/a-page-without-a-note'] }, createElement(PageHeaderBar, { title: 'Screens', showCopyLink: false, ...props } as never)))
    })

  it('shows the purpose under the title even when the page has help', () => {
    render({ purpose: 'Every screen of your app with its review.', helpTitle: 'About', helpWhatIsIt: 'What it is.' })
    expect(container.querySelector('[data-testid="page-header-description"]')?.textContent).toBe('Every screen of your app with its review.')
  })

  it('keeps the old description hidden when the page has help, and shows it when it has none', () => {
    render({ description: 'Old developer line.', helpTitle: 'About', helpWhatIsIt: 'What it is.' })
    expect(container.querySelector('[data-testid="page-header-description"]')).toBeNull()
    render({ description: 'A plain line.' })
    expect(container.querySelector('[data-testid="page-header-description"]')?.textContent).toBe('A plain line.')
  })
})

describe('PageHeaderBar as one line', () => {
  const heading = (strip: unknown, keepTitle = false) => {
    const box = document.createElement('div')
    const at = createRoot(box)
    act(() => at.render(createElement(MemoryRouter, null, createElement(PageHeaderBar, { title: 'Connect', strip: strip as never, keepTitle }))))
    const cls = box.querySelector('h2')!.className
    act(() => at.unmount())
    return cls
  }

  it('shows the title at every width when the page has no tabs, and leaves the line to the tabs when it has', () => {
    expect(heading(null)).not.toContain('sr-only')
    // A hub with one view has no tabs either.
    expect(heading('hub')).not.toContain('sr-only')
    expect(heading(createElement('nav', null, 'Tabs'))).toContain('sr-only')
    // A line of numbers is not tabs: nothing in it names the page.
    expect(heading(createElement('p', null, '12 devices'), true)).not.toContain('sr-only')
  })
})
