/**
 * @vitest-environment jsdom
 *
 * The flow map (2026-12-24): it fits its frame whole at full type size, so nothing is dragged or
 * zoomed; and picking a page lists every way in and out, also the moves and links the tree leaves out.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JourneyCanvas } from './JourneyCanvas'
import type { JourneyMap, JourneyNode } from '../../lib/journeys'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const node = (path: string, over: Partial<JourneyNode> = {}): JourneyNode => ({ path, label: path, visits: 10, entries: 2, exits: 0, exitRate: 0.2, inScan: true, inbound: 1, outbound: 1, depth: 1, broken: false, issues: [], ...over })
const MAP: JourneyMap = {
  stats: { sessions: 10, pageViews: 30, pages: 4, avgPagesPerSession: 3, bounceRate: 0.1, sampled: false },
  score: 88,
  rootPath: '/',
  nodes: [node('/'), node('/pricing', { issues: ['dead_end'] }), node('/signup'), node('/lonely', { visits: 0 })],
  edges: [
    { from: '/', to: '/pricing', moves: 9, linked: true },
    { from: '/pricing', to: '/signup', moves: 4, linked: false },
    { from: '/', to: '/signup', moves: 3, linked: true },
    { from: '/', to: '/lonely', moves: 0, linked: true },
  ],
  flows: [],
  findings: [],
}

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
const draw = (selected: string | null, onSelect = vi.fn()) => {
  act(() => root.render(createElement(JourneyCanvas, { map: MAP, mode: 'flow', hasScan: true, findings: [], selected, onSelect })))
  return onSelect
}

describe('JourneyCanvas', () => {
  it('keeps page names and the numbers on the lines at 14px, and says where each move comes from', () => {
    draw(null)
    const moves = [...host.querySelectorAll('[data-testid="journey-moves"]')]
    expect(moves.map((m) => m.textContent)).toEqual(['9 from /', '4 from /pricing'])
    for (const m of moves) expect(m.className).toContain('@3xl/map:text-sm')
    for (const b of host.querySelectorAll('[data-testid="journey-page"]')) expect(b.querySelector('span')!.className).toContain('text-sm')
    expect(host.textContent).toContain('1 more page not on the map')
    expect(host.textContent).toContain('A dashed line: the page has no link there.')
  })

  it('a picked page lists every way in and out, drawn or not, and the links nobody used', () => {
    draw('/signup')
    const picked = () => host.querySelector('[data-testid="journey-picked"]')!.textContent!
    expect(picked()).toContain('/pricing 4 (no link) · / 3')
    draw('/')
    expect(picked()).toContain('/pricing 9 · /signup 3')
    expect(picked()).toContain('Links nobody used/lonely')
  })

  it('a press picks a page, and a second press shows every page again', () => {
    const onSelect = draw(null)
    const card = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="journey-page"]')].find((b) => b.textContent!.startsWith('/pricing'))!
    act(() => card().click())
    expect(onSelect).toHaveBeenLastCalledWith('/pricing')
    draw('/pricing', onSelect)
    expect(card().getAttribute('aria-pressed')).toBe('true')
    act(() => card().click())
    expect(onSelect).toHaveBeenLastCalledWith(null)
  })
})
