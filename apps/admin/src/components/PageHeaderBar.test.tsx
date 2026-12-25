/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/PageHeaderBar.test.tsx
 * PURPOSE: The mobile PDCA/overview chip must stay inside the header row.
 *
 * OVERVIEW:
 * - At 390px the breadcrumb is hidden, so PageHeaderBar renders the chip
 *   itself. The overview label ("Overview — your loop at a glance") is wider
 *   than the column; when the chip could not shrink it overflowed its row and
 *   rendered on top of the right-hand freshness pill.
 * - Asserts the chip is shrinkable and its label truncates instead.
 *
 * DEPENDENCIES: react-dom/client, react-router-dom (MemoryRouter), vitest.
 *
 * NOTES: jsdom has no layout engine, so the guard is on the layout contract
 * (classes) rather than measured geometry.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PageHeaderBar } from './PageHeaderBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('PageHeaderBar overview chip', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // Phone viewport: the breadcrumb is hidden, so the chip renders here.
    window.matchMedia = ((q: string) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as unknown as typeof window.matchMedia
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  // A heading other than the chip's own word, so the chip renders (a chip that repeats the
  // heading is hidden: see the last test).
  function renderDashboardHeader(title = 'A long dashboard heading') {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/dashboard'] },
          createElement(
            PageHeaderBar,
            { title, showCopyLink: false },
            createElement('span', null, 'now'),
          ),
        ),
      )
    })
  }

  it('renders a chip that can shrink instead of overflowing the row', () => {
    renderDashboardHeader()
    const chip = container.querySelector<HTMLElement>('[aria-label^="Home:"]')
    expect(chip).not.toBeNull()
    const cls = chip!.className
    expect(cls).toContain('min-w-0')
    expect(cls).toContain('max-w-full')
    expect(cls.split(/\s+/)).not.toContain('shrink-0')
    // The tooltip anchor is the actual flex item — it must shrink too.
    expect(chip!.parentElement!.className).toContain('min-w-0')
  })

  it('truncates the chip label rather than widening the header', () => {
    renderDashboardHeader()
    const chip = container.querySelector<HTMLElement>('[aria-label^="Home:"]')
    // The label is the page's own word ("Home", 2026-11-18), not "PDCA …" (P5).
    const label = Array.from(chip!.querySelectorAll('span')).find((el) => el.textContent === 'Home')
    expect(label).toBeDefined()
    expect(label!.className).toContain('truncate')
  })

  it('hides the chip when it repeats the heading ("Home" over Home)', () => {
    renderDashboardHeader('Home')
    expect(container.querySelector('[aria-label^="Home:"]')).toBeNull()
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
      root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(PageHeaderBar, { title: 'Screens', showCopyLink: false, ...props } as never)))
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
