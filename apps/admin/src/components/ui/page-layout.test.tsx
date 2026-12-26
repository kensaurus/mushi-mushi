/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/page-layout.test.tsx
 * PURPOSE: Desktop is not a wide phone (2026-12-10). The page-body primitives:
 *          - PageColumns puts its aside beside the main column from a 56rem body, with the
 *            container query on a wrapper (never on the grid it sizes) and one column below;
 *          - ListRow is one line whose detail opens on a click on the row or its toggle, never
 *            on a click on a link or control inside it;
 *          - PageEmpty and PageFirstStep placement="page" centre one next step.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListRow, ListRows, PageColumns, PageEmpty } from './page-layout'
import { PageFirstStep } from './page-first-step'
import { PAGE_COLUMNS_GRID, PAGE_COLUMNS_PANEL_GRID, LIST_ROWS_GRID } from '../../lib/pageLayout'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (node: ReactNode) => act(() => root.render(<MemoryRouter>{node}</MemoryRouter>))
const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/)

describe('PageColumns', () => {
  it('puts the aside beside the main column, the container on the wrapper, one column as the base', () => {
    render(
      <PageColumns aside={<p>Context</p>} asideLabel="More on fixes">
        <p>Main</p>
      </PageColumns>,
    )
    const wrapper = host.querySelector('[data-page-columns]')!
    const grid = wrapper.firstElementChild!
    // The container query reads the wrapper; the grid never queries itself (container-query-self-trap).
    expect(classes(wrapper)).toContain('@container')
    expect(classes(grid)).not.toContain('@container')
    expect(grid.getAttribute('class')).toBe(PAGE_COLUMNS_GRID)
    expect(PAGE_COLUMNS_GRID).toMatch(/(^| )grid-cols-1( |$)/)
    expect(PAGE_COLUMNS_GRID).toContain('@4xl:grid-cols-[minmax(0,1fr)_var(--container-aside)]')
    // Main first in the DOM, so a phone reads the page's job before its context.
    expect(grid.children[0]!.hasAttribute('data-page-main')).toBe(true)
    const aside = grid.children[1]!
    expect(aside.tagName).toBe('ASIDE')
    expect(aside.getAttribute('aria-label')).toBe('More on fixes')
  })

  it('asideFirst puts the aside first in reading order and still on the right from 56rem', () => {
    render(
      <PageColumns asideFirst aside={<p>Which check</p>}>
        <p>Problems</p>
      </PageColumns>,
    )
    const grid = host.querySelector('[data-page-columns] > div')!
    // DOM order is reading, Tab and phone order: the aside first.
    expect(grid.children[0]!.tagName).toBe('ASIDE')
    expect(grid.children[1]!.hasAttribute('data-page-main')).toBe(true)
    // Desktop places both on row 1, the aside in column 2, whatever the DOM order.
    expect(classes(grid.children[0]!)).toEqual(expect.arrayContaining(['@4xl:col-start-2', '@4xl:row-start-1']))
    expect(classes(grid.children[1]!)).toEqual(expect.arrayContaining(['@4xl:col-start-1', '@4xl:row-start-1']))
  })

  it('a panel aside (a table beside the main column) is 30rem from a 64rem body, both placed there', () => {
    render(
      <PageColumns asideWidth="panel" aside={<p>Release notes</p>}>
        <p>What is live</p>
      </PageColumns>,
    )
    const grid = host.querySelector('[data-page-columns] > div')!
    expect(grid.getAttribute('class')).toBe(PAGE_COLUMNS_PANEL_GRID)
    expect(PAGE_COLUMNS_PANEL_GRID).toContain('@5xl:grid-cols-[minmax(0,1fr)_var(--container-panel)]')
    expect(classes(grid.children[0]!)).toContain('@5xl:col-start-1')
    expect(classes(grid.children[1]!)).toContain('@5xl:col-start-2')
  })

  it('without an aside it is one column and draws no empty aside', () => {
    render(
      <PageColumns aside={null}>
        <p>Main</p>
      </PageColumns>,
    )
    expect(host.querySelector('aside')).toBeNull()
    expect(host.querySelector('[data-page-columns] > div')!.getAttribute('class')).toBe('grid grid-cols-1')
  })
})

describe('ListRow', () => {
  const row = (onLink = vi.fn()) => (
    <ListRows aria-label="Findings">
      <ListRow
        data-testid="row"
        mark={<span>High</span>}
        title={<a href="#x" onClick={onLink}>Open table</a>}
        sub="Anyone can read it"
        meta={<span>Back open</span>}
        actions={<button type="button">Fix it</button>}
        detail={<p data-testid="detail">The whole story</p>}
        toggleLabel="More on Open table"
      />
    </ListRows>
  )

  it('shares one set of columns across the list: mark, title, meta, actions', () => {
    render(row())
    expect(host.querySelector('ul')!.getAttribute('class')).toContain(LIST_ROWS_GRID)
    expect(LIST_ROWS_GRID).toContain('sm:grid-cols-[auto_minmax(min(16rem,40%),1fr)_auto_auto]')
    const li = host.querySelector('[data-testid="row"]')!
    expect(classes(li)).toEqual(expect.arrayContaining(['sm:col-span-full', 'sm:grid', 'sm:grid-cols-subgrid']))
    expect(li.textContent).toContain('Anyone can read it')
  })

  it('opens on its toggle and on a click on the row, never on a link or a button inside it', () => {
    const onLink = vi.fn((e: { preventDefault: () => void }) => e.preventDefault())
    render(row(onLink))
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="list-row-toggle"]')!
    expect(toggle.getAttribute('aria-label')).toBe('More on Open table')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('[data-testid="detail"]')).toBeNull()

    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('[data-testid="detail"]')!.textContent).toBe('The whole story')
    expect(host.querySelector(`#${CSS.escape(toggle.getAttribute('aria-controls')!)}`)).not.toBeNull()

    // The row's own link and its action leave the detail as it is.
    act(() => host.querySelector<HTMLAnchorElement>('a')!.click())
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Fix it')!.click())
    expect(onLink).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="detail"]')).not.toBeNull()

    // A click on the row's plain text closes it.
    act(() => (host.querySelector('[data-testid="row"] [data-list-row-sub]') as HTMLElement).click())
    expect(host.querySelector('[data-testid="detail"]')).toBeNull()
  })

  it('stays open while the person reads its detail: a click inside the detail never closes it', () => {
    render(row())
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="list-row-toggle"]')!.click())
    act(() => host.querySelector<HTMLElement>('[data-testid="detail"]')!.click())
    expect(host.querySelector('[data-testid="detail"]')).not.toBeNull()
  })

  it('a warning that arrives with a reload opens its row; the person\'s own choice then holds', () => {
    const one = (warned: boolean) => (
      <ListRows>
        <ListRow data-testid="a" title="Open table" detail={<p data-testid="detail">Checks failing</p>} defaultOpen={warned} />
      </ListRows>
    )
    render(one(false))
    expect(host.querySelector('[data-testid="detail"]')).toBeNull()
    // The same row (same key) re-renders with a warning: it opens.
    render(one(true))
    expect(host.querySelector('[data-testid="detail"]')).not.toBeNull()
    // The person closes it; a later render with the warning still there leaves it closed.
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="list-row-toggle"]')!.click())
    render(one(true))
    expect(host.querySelector('[data-testid="detail"]')).toBeNull()
  })

  it('on a phone keeps the chevron on the title line and puts the buttons under the facts', () => {
    render(
      <ListRows>
        <ListRow data-testid="a" mark="4" title="No fix ever started" meta="longest wait: 22 days" actions={<button type="button">A long button</button>} detail="More" />
        <ListRow data-testid="b" title="No facts" actions={<button type="button">Open</button>} detail="More" />
      </ListRows>,
    )
    const row = host.querySelector('[data-testid="a"]')!
    expect(classes(row)).toEqual(expect.arrayContaining(['max-sm:grid', 'max-sm:grid-cols-(--list-row-phone)']))
    const order = (el: Element) => Number(/max-sm:order-(\d)/.exec(el.getAttribute('class') ?? '')?.[1] ?? 0)
    const toggle = row.querySelector('[data-testid="list-row-toggle"]')!
    const meta = [...row.querySelectorAll('div')].find((d) => d.textContent === 'longest wait: 22 days')!
    const actions = [...row.querySelectorAll('button')].find((b) => b.textContent === 'A long button')!.parentElement!
    expect([order(toggle), order(meta), order(actions)]).toEqual([1, 2, 3])
    expect(classes(host.querySelector('[data-testid="b"]')!)).not.toContain('max-sm:grid')
  })

  it('starts open when asked (a warning the page wants seen), and a row with no detail has no toggle', () => {
    render(
      <ListRows>
        <ListRow data-testid="a" title="Warned" detail={<p data-testid="detail">Checks failing</p>} defaultOpen />
        <ListRow data-testid="b" title="Plain" />
      </ListRows>,
    )
    expect(host.querySelector('[data-testid="detail"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="b"] [data-testid="list-row-toggle"]')).toBeNull()
    expect(host.querySelector('[data-testid="b"]')!.hasAttribute('data-open')).toBe(false)
  })
})

describe('empty pages and card grids', () => {
  it('PageEmpty centres one sentence and one next step', () => {
    render(<PageEmpty title="No fixes yet" sentence="Open a bug to start one." action={<button type="button">Open Bugs</button>} />)
    const box = host.querySelector('[data-testid="page-empty"]')!
    expect(classes(box)).toEqual(expect.arrayContaining(['items-center', 'justify-center', 'text-center']))
    expect(box.textContent).toContain('Open Bugs')
  })

  it('PageFirstStep placement="page" is the centred empty page, with its own test id and button', () => {
    render(<PageFirstStep title="No user stories yet" sentence="Map your live site." action={{ label: 'Map my live site', to: '/inventory?tab=discovery' }} learnMore={{ label: 'Or write the map file yourself', to: '/inventory?tab=yaml' }} placement="page" data-testid="first" />)
    const box = host.querySelector('[data-testid="first"]')!
    expect(box.hasAttribute('data-page-empty')).toBe(true)
    expect(box.querySelector('a[href="/inventory?tab=discovery"]')!.textContent).toContain('Map my live site')
    expect(box.textContent).toContain('Or write the map file yourself')
  })
})
