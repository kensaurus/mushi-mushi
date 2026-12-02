/**
 * Diagram v2 drill-down in the console (2026-12-02): the canvas opens on the
 * group overview, a group click shows that group's parts with an
 * "All groups" crumb and the groups it talks to, and a version 1 diagram
 * stays one picture with no crumb. React Flow is stubbed: jsdom has no
 * layout, and the contract here is which nodes are drawn and what a click does.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: (props: {
    nodes: Array<{ id: string; type: string; data: { label: string } }>
    onNodeClick: (e: unknown, node: unknown) => void
  }) =>
    createElement(
      'div',
      { 'data-testid': 'flow' },
      props.nodes.map((n) =>
        createElement(
          'button',
          { key: n.id, type: 'button', 'data-node': n.id, 'data-type': n.type, onClick: (e: unknown) => props.onNodeClick(e, n) },
          n.data.label,
        ),
      ),
    ),
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
}))

import { ExploreDiagramCanvas } from './ExploreDiagramCanvas'
import type { DiagramGraph } from '../../lib/repoUnderstanding'

const GRAPH: DiagramGraph = {
  groups: [
    { id: 'web', label: 'Web app', x: 0, y: 0, w: 252, h: 200 },
    { id: 'api', label: 'API', x: 324, y: 0, w: 252, h: 200 },
  ],
  nodes: [
    { id: 'page', label: 'Page', group: 'web', path: 'apps/web', description: '', x: 16, y: 52 },
    { id: 'form', label: 'Form', group: 'web', path: null, description: '', x: 16, y: 136 },
    { id: 'route', label: 'Route', group: 'api', path: 'apps/api', description: '', x: 340, y: 52 },
  ],
  edges: [
    { from: 'page', to: 'form', label: 'renders' },
    { from: 'page', to: 'route', label: 'calls' },
    { from: 'form', to: 'route', label: 'posts' },
  ],
  overview: {
    v: 2,
    boxes: [
      { id: 'web', x: 0, y: 0, w: 220, h: 64, nodes: 2 },
      { id: 'api', x: 316, y: 0, w: 220, h: 64, nodes: 1 },
    ],
    edges: [{ from: 'web', to: 'api', count: 2 }],
    detail: [
      { group: 'web', w: 512, h: 64, nodes: [{ id: 'page', x: 0, y: 0 }, { id: 'form', x: 292, y: 0 }] },
      { group: 'api', w: 220, h: 64, nodes: [{ id: 'route', x: 0, y: 0 }] },
    ],
  },
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const drawn = () => [...container.querySelectorAll('[data-testid="flow"] button')].map((b) => b.getAttribute('data-node'))
const crumbs = () => container.querySelector('[data-testid="explore-diagram-crumbs"]')

function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found')
  act(() => (el as HTMLElement).click())
}

describe('ExploreDiagramCanvas', () => {
  it('opens on the groups, drills into one, selects a part, and goes back', () => {
    const onSelect = vi.fn()
    act(() => root.render(createElement(ExploreDiagramCanvas, { graph: GRAPH, selectedId: null, onSelect })))
    expect(drawn()).toEqual(['group:web', 'group:api'])
    expect(crumbs()?.textContent).toContain('2 groups')

    click(container.querySelector('[data-node="group:web"]'))
    expect(drawn()).toEqual(['page', 'form'])
    expect(crumbs()?.textContent).toContain('Web app')
    expect(crumbs()?.textContent).toContain('talks to API (2)')
    expect(onSelect).toHaveBeenLastCalledWith(null)

    click(container.querySelector('[data-node="form"]'))
    expect(onSelect).toHaveBeenLastCalledWith('form')

    click([...crumbs()!.querySelectorAll('button')].find((b) => b.textContent === 'All groups'))
    expect(drawn()).toEqual(['group:web', 'group:api'])
  })

  it('draws a version 1 diagram as one picture, with no crumb', () => {
    const { overview: _overview, ...v1 } = GRAPH
    act(() => root.render(createElement(ExploreDiagramCanvas, { graph: v1, selectedId: null, onSelect: vi.fn() })))
    expect(crumbs()).toBeNull()
    expect(drawn()).toEqual(expect.arrayContaining(['page', 'form', 'route']))
  })
})
