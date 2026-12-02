/**
 * Nothing floats over the folder view (2026-12-02). With the unconnected
 * folders in a grid the boxes fill the canvas, and on live data the count
 * chip (top-left) and the minimap (top-right) covered boxes. The counts are
 * in the page readout above the canvas; the folder view, always fit to the
 * canvas, draws no minimap. React Flow is stubbed: the contract is what
 * the canvas puts on top of the picture.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: ({ children }: { children: ReactNode }) => createElement('div', { 'data-testid': 'flow' }, children),
  Background: () => null,
  MiniMap: () => createElement('div', { 'data-testid': 'minimap' }),
  Panel: ({ children, position }: { children: ReactNode; position: string }) =>
    createElement('div', { 'data-panel': position }, children),
  Handle: () => null,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  useReactFlow: () => ({ fitView: vi.fn(), zoomIn: vi.fn(), zoomOut: vi.fn() }),
}))

import { ExploreCanvas } from './ExploreCanvas'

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

function render(boxCount?: number) {
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(ExploreCanvas, {
          flowNodes: [],
          flowEdges: [],
          nodeCount: 1000,
          edgeCount: 6,
          onNodeClick: vi.fn(),
          onPaneClick: vi.fn(),
          boxCount,
        }),
      ),
    ),
  )
}

describe('ExploreCanvas overlays', () => {
  it('draws no minimap and no count chip over the folder view', () => {
    render(40)
    expect(container.querySelector('[data-testid="minimap"]')).toBeNull()
    expect(container.querySelector('[data-panel="top-left"]')).toBeNull()
    expect(container.textContent).not.toContain('40 boxes')
  })

  it('keeps the minimap for the file and symbol graph', () => {
    render(undefined)
    expect(container.querySelector('[data-testid="minimap"]')).not.toBeNull()
    expect(container.querySelector('[data-panel="top-left"]')).toBeNull()
  })
})
