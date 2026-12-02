/**
 * @vitest-environment jsdom
 */

/**
 * The layer lanes fit a desktop row and say when they don't (2026-12-02).
 * Each lane sized itself to its content up to 13rem, so six lanes needed
 * ~1,450 px: at 1280 the Config lane was cut off at the right edge with
 * nothing showing that the strip scrolls (before-shots 2026-12-02).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExploreLayerLane, laneRowMinWidth } from './ExploreLayerLane'
import type { ExploreLayer, ExploreNode } from './exploreTypes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LAYERS: ExploreLayer[] = ['ui', 'lib', 'backend', 'test', 'config', 'other']
const nodes: ExploreNode[] = LAYERS.map((layer, i) => ({
  id: `n${i}`,
  node_type: 'code_file',
  label: `${layer}-file.ts`,
  metadata: { layer, file_path: `src/${layer}/${layer}-file.ts` } as ExploreNode['metadata'],
}))

let container: HTMLDivElement
let root: Root
const box = { clientWidth: 0, scrollWidth: 0 }
const saved: Record<string, PropertyDescriptor | undefined> = {}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  for (const key of ['clientWidth', 'scrollWidth'] as const) {
    saved[key] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => box[key] })
  }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  for (const key of ['clientWidth', 'scrollWidth']) {
    if (saved[key]) Object.defineProperty(HTMLElement.prototype, key, saved[key]!)
  }
})

async function render() {
  await act(async () => {
    root.render(
      createElement(ExploreLayerLane, {
        nodes,
        edges: [],
        selectedId: null,
        highlightIds: new Set<string>(),
        onSelect: vi.fn(),
        onClear: vi.fn(),
      }),
    )
  })
}

const strip = () => container.querySelector<HTMLDivElement>('[role="region"]')!
const row = () => strip().firstElementChild as HTMLDivElement

const realMatchMedia = window.matchMedia
afterEach(() => {
  window.matchMedia = realMatchMedia
})
function setSideBySide(on: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: on && query === '(min-width: 640px)',
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

/** laneRowMinWidth's rem value at a 16 px root. */
function px(rem: string): number {
  expect(rem).toMatch(/^\d+(\.\d+)?rem$/)
  return parseFloat(rem) * 16
}

describe('ExploreLayerLane width', () => {
  it('lanes share the row instead of sizing to their content', async () => {
    setSideBySide(true)
    await render()
    const lanes = container.querySelectorAll('[data-testid="explore-layer-lane"]')
    expect(lanes).toHaveLength(6)
    for (const lane of lanes) expect(lane.className).toMatch(/\bsm:flex-1\b/)
    // A max-content (or min-content: truncated hub names are nowrap) row is what pushed
    // the last lanes past 1280. The row's floor is the lanes' floors instead.
    expect(row().className).not.toMatch(/\bsm:(w-max|min-w-min|min-w-max)\b/)
    expect(row().style.minWidth).toBe(laneRowMinWidth(6))
  })

  it('six lanes fit beside the sidebar at 1280 (~980 px)', () => {
    expect(px(laneRowMinWidth(6))).toBe(948)
    expect(px(laneRowMinWidth(6))).toBeLessThanOrEqual(980)
  })

  it('a phone stacks the lanes with no row minimum', async () => {
    setSideBySide(false)
    await render()
    expect(row().style.minWidth).toBe('')
  })

  it('fades the right edge while more lanes sit past it, and stops at the end', async () => {
    box.clientWidth = 700
    box.scrollWidth = 900
    await render()
    expect(strip().dataset.scrollMore).toBe('true')
    expect(strip().className).toContain('mask-image')

    await act(async () => {
      Object.defineProperty(strip(), 'scrollLeft', { configurable: true, value: 200 })
      strip().dispatchEvent(new Event('scroll'))
    })
    expect(strip().dataset.scrollMore).toBeUndefined()
    expect(strip().className).not.toContain('mask-image')
  })

  it('shows no fade when every lane fits', async () => {
    box.clientWidth = 1000
    box.scrollWidth = 1000
    await render()
    expect(strip().dataset.scrollMore).toBeUndefined()
    expect(strip().className).not.toContain('mask-image')
  })
})
