/**
 * @vitest-environment jsdom
 *
 * The top paths read as a ranked list (owner, 2026-11-18): most visits first,
 * a bar on the scale of all visits (until 2026-12-24: of the busiest path), and a sentence for screen readers.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FirstPagesSection, FlowsSection } from './JourneyFindings'
import type { JourneyMap, JourneyNode } from '../../lib/journeys'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('FlowsSection (top paths)', () => {
  it('ranks the paths with bars and says each one in words', () => {
    act(() =>
      root.render(
        createElement(FlowsSection, {
          flows: [
            { pages: ['/', '/pricing'], sessions: 4 },
            { pages: ['/', '/signup', '/app'], sessions: 8 },
          ],
          totalSessions: 16,
        }),
      ),
    )
    const items = host.querySelectorAll('[data-testid="journey-top-paths"] > li')
    expect(items).toHaveLength(2)
    expect(items[0].querySelector('.sr-only')?.textContent).toBe('/ then /signup then /app: 8 visits, 50% of all visits')
    const fills = host.querySelectorAll<HTMLElement>('[data-testid="bar-cell-fill"]')
    expect(fills[0].style.width).toBe('50%')
    expect(fills[1].style.width).toBe('25%')
  })

  it('explains an empty list', () => {
    act(() => root.render(createElement(FlowsSection, { flows: [], totalSessions: 0 })))
    expect(host.textContent).toContain('Paths appear once at least two visits take the same route.')
  })
})

describe('FirstPagesSection', () => {
  it('gives each page a bar, and the sum of the other pages a number and a share but no bar', () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({ path: `/p${i}`, entries: i < 10 ? 5 : 25 }) as JourneyNode)
    const map = { stats: { sessions: 100, pages: 12 }, nodes } as unknown as JourneyMap
    act(() => root.render(createElement(FirstPagesSection, { map })))
    const items = [...host.querySelectorAll('[data-testid="journey-first-pages"] > li')]
    expect(items).toHaveLength(11)
    expect(items.map((li) => li.querySelectorAll('[data-testid="bar-cell-fill"]').length)).toEqual([...Array(10).fill(1), 0])
    expect(items[10]!.textContent).toContain('2 more pages')
    expect(items[10]!.textContent).toContain('10%')
  })
})
