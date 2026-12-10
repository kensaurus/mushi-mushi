/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/page-layout.test.tsx
 * PURPOSE: Desktop is not a wide phone (2026-12-10). The page-body primitives:
 *          - PageColumns puts its aside beside the main column from a 56rem body, with the
 *            container query on a wrapper (never on the grid it sizes) and one column below;
 *          - ListRow is one line whose detail opens on a click on the row or its toggle, never
 *            on a click on a link or control inside it;
 *          - StatCells draw the numbers as cells: a link says where it goes, a filter is pressed;
 *          - PageEmpty and PageFirstStep placement="page" centre one next step.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListRow, ListRows, PageColumns, PageEmpty, CardGrid } from './page-layout'
import { StatCells } from './stat-line'
import { PageFirstStep } from './page-first-step'
import { PAGE_COLUMNS_GRID, LIST_ROWS_GRID, CARD_GRID } from '../../lib/pageLayout'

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
    expect(LIST_ROWS_GRID).toContain('sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]')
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
    act(() => (host.querySelector('[data-testid="row"] .truncate.text-xs') as HTMLElement).click())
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

describe('StatCells', () => {
  it('draws each number as a cell: value, label, detail spoken; a link says where it goes; a filter is pressed', () => {
    const onClick = vi.fn()
    render(
      <StatCells
        label="This check in numbers"
        data-testid="cells"
        items={[
          { key: 'screens', label: 'Scored screens', value: 12, detail: 'No duplicates' },
          { key: 'serious', label: 'Serious problems', value: 3, dot: 'danger', to: '/screens?causes=serious', linkText: 'Show the serious problems' },
          { key: 'many', label: 'On many screens', value: 2, onClick, active: true },
        ]}
      />,
    )
    const list = host.querySelector('ul[aria-label="This check in numbers"]')!
    expect(list.querySelectorAll('li')).toHaveLength(3)
    expect(host.querySelector('[data-testid="cells"]')!.textContent).toContain('No duplicates')
    const link = list.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/screens?causes=serious')
    expect(link.textContent).toContain('Show the serious problems')
    const toggle = list.querySelector('button')!
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    act(() => toggle.click())
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('no numbers, no strip', () => {
    render(<StatCells label="Nothing" items={[]} data-testid="cells" />)
    expect(host.querySelector('[data-testid="cells"]')).toBeNull()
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

  it('CardGrid is the one card grid (CARD_GRID), reading a container on its wrapper', () => {
    render(<CardGrid data-testid="grid"><li>One</li></CardGrid>)
    const list = host.querySelector('[data-testid="grid"]')!
    expect(list.getAttribute('class')).toContain(CARD_GRID)
    expect(classes(list)).not.toContain('@container')
    expect(classes(list.parentElement)).toContain('@container')
  })
})
