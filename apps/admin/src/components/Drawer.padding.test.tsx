/**
 * @vitest-environment jsdom
 */

/**
 * A drawer's body has no inset of its own, so a drawer of plain fields and text sat flush against the
 * panel's edge (live 2026-12-19, "Your weekly reading time"). `padded` gives it the header's inset, and
 * the drawers that hold plain content all pass it; the ones that pad their own content do not.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Drawer } from './Drawer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

const body = () => document.querySelector('[data-drawer-body]')!

describe('Where the focus starts', () => {
  const show = (props: object) => act(() => root.render(createElement(Drawer, { open: true, onClose: () => {}, children: createElement('input', { id: 'field' }), ...props } as never)))
  it('on the title, never on "Close"; without a title, in the first field', () => {
    show({ title: 'Preview' })
    expect(document.activeElement?.tagName).toBe('H2')
    act(() => root.unmount())
    root = createRoot(container)
    show({ ariaLabel: 'Note' })
    expect(document.activeElement?.id).toBe('field')
  })
})

describe('Drawer body inset', () => {
  it('padded gives the body the header inset; left off, the content pads itself', () => {
    act(() => root.render(createElement(Drawer, { open: true, onClose: () => {}, title: 'T', padded: true, children: createElement('p', null, 'x') })))
    expect(body().className).toContain('px-4 py-3')
    act(() => root.render(createElement(Drawer, { open: true, onClose: () => {}, title: 'T', children: createElement('p', null, 'x') })))
    expect(body().className).not.toContain('px-4')
  })

  it('every drawer of plain fields and text passes padded', () => {
    const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
    for (const f of [
      'components/promises/AttentionBudgetDrawer.tsx',
      'components/promises/NorthStarBaselineDrawer.tsx',
      'components/promises/PromiseTargetsDrawer.tsx',
      'components/inventory/CrawlerSettingsDrawer.tsx',
      'components/inventory/MapLiveDrawer.tsx',
      'components/inventory/SiteWatchDrawer.tsx',
      'components/providers/ThresholdsDrawer.tsx',
      'components/iterate/PdcaRunDrawer.tsx',
      'pages/LessonsPage.tsx',
      'components/releases/ReleaseDrawer.tsx',
      'pages/DriftPage.tsx',
    ]) expect(src(f), f).toMatch(/<Drawer padded\b/)
  })
})
