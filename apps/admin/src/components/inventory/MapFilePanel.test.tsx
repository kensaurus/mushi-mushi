// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/inventory/MapFilePanel.test.tsx
 * PURPOSE: With no map file saved, the panel leads to the same first step as the lists; for somebody who may
 *          not change the app it only says so.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./CrawlerSettingsCard', () => ({ CrawlerSettingsCard: () => null }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({}) }))

import { MapFilePanel } from './MapFilePanel'

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const none = (locked: string | null) => {
  act(() => root.render(createElement(MemoryRouter, null, createElement(MapFilePanel, { projectId: 'p1', saved: null, issues: [], locked, onSaved: () => {} }))))
  return host.querySelector('[data-testid="inventory-yaml-none"]')
}

it('leads to "Map my live site", as a link', () => {
  expect(none(null)?.querySelector('a')?.getAttribute('href')).toBe('/inventory?tab=discovery&map=1#map-live')
})

it('only says so to somebody who may not map it', () => {
  expect(none('Read only')?.textContent).toBe('No map file saved yet.')
})
