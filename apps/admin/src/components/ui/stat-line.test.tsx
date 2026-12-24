/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/stat-line.test.tsx
 * PURPOSE: A page's numbers on one line (ADR 0081): the old tile's sub-line
 *          is spoken after the value, a filter is a pressed toggle, and a
 *          linked number says where it goes. It holds up for any project:
 *          no numbers draws nothing, a long label truncates, a wrap never
 *          starts a line with the separator.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatLine } from './stat-line'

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

describe('StatLine', () => {
  it('spread spaces one line of numbers across the page; without it the line packs left (ADR 0081)', () => {
    const items = [
      { key: 'a', label: 'Scored screens', value: 12 },
      { key: 'b', label: 'Serious problems', value: 3 },
    ]
    act(() => root.render(<StatLine label="This check in numbers" spread items={items} />))
    expect(host.querySelector('ul[aria-label="This check in numbers"]')!.className).toContain('justify-between')
    act(() => root.render(<StatLine label="This check in numbers" items={items} />))
    expect(host.querySelector('ul[aria-label="This check in numbers"]')!.className).not.toContain('justify-between')
  })

  it('reads as one list of label and value, with the detail spoken and on hover', () => {
    act(() =>
      root.render(
        <StatLine
          label="Bugs by severity"
          lead="Last 14 days, not fixed:"
          items={[
            { key: 'critical', label: 'Critical', value: 2, dot: 'danger', detail: '3 filed · 1 closed' },
            { key: 'low', label: 'Low', value: 0 },
          ]}
        />,
      ),
    )
    const list = host.querySelector('ul[aria-label="Bugs by severity"]')!
    expect(list.querySelectorAll('li')).toHaveLength(2)
    expect(host.textContent).toContain('Last 14 days, not fixed:')
    const first = list.querySelector('li')!
    expect(first.textContent).toContain('Critical2')
    expect(first.querySelector('.sr-only')?.textContent).toBe('. 3 filed · 1 closed')
    expect(first.querySelector('[title="3 filed · 1 closed"]')).not.toBeNull()
    // The separator is decoration, in the gap before an item, and the list's left edge cuts it off:
    // no line of a wrapped list starts or ends with "·" (a phone's lines ended with one, 2026-12-23).
    expect(first.querySelector('[aria-hidden="true"]')?.textContent).not.toBe('·')
    const mark = list.querySelectorAll('li')[1]!.firstElementChild!
    expect(mark.getAttribute('aria-hidden')).toBe('true')
    expect(mark.textContent).toBe('·')
    expect(mark.className).toContain('absolute')
    expect(list.className).toContain('[clip-path:')
  })

  it('draws nothing when there are no numbers', () => {
    act(() => root.render(<StatLine label="Counts" lead="Last 14 days:" items={[]} data-testid="empty-line" />))
    expect(host.innerHTML).toBe('')
  })

  it('keeps a long label inside the line: it truncates, with the whole label on hover', () => {
    const long = 'Problems seen on more than one screen of the checkout flow in the last fourteen days'
    act(() => root.render(<StatLine label="Counts" items={[{ key: 'long', label: long, value: 12 }]} />))
    const li = host.querySelector('li')!
    expect(li.className).toContain('max-w-full')
    const labelEl = host.querySelector(`[title="${long}"]`)!
    expect(labelEl.className).toContain('truncate')
    expect(labelEl.className).toContain('min-w-0')
  })

  it('makes a filter a pressed toggle with a 32 px target', () => {
    const onClick = vi.fn()
    act(() => root.render(<StatLine label="Counts" items={[{ key: 'high', label: 'High', value: 1, onClick, active: true, testId: 'stat-high' }]} />))
    const button = host.querySelector<HTMLButtonElement>('[data-testid="stat-high"]')!
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.className).toContain('min-h-8')
    expect(button.className).toContain('max-sm:min-h-10')
    act(() => button.click())
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('makes a linked number a link that says where it goes', () => {
    act(() =>
      root.render(
        <MemoryRouter>
          <StatLine label="Counts" items={[{ key: 'serious', label: 'Serious problems', value: 4, to: '/screens?causes=serious', linkText: 'Show the serious problems' }]} />
        </MemoryRouter>,
      ),
    )
    const link = host.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/screens?causes=serious')
    expect(link.textContent).toContain('Show the serious problems')
  })
})
