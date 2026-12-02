/**
 * @vitest-environment jsdom
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePublishPageContext } from './pageContext'
import { useDocumentTitle } from './useDocumentTitle'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  vi.unstubAllGlobals()
})

function Page({ route, title, summary }: { route: string; title: string; summary?: string }) {
  usePublishPageContext({ route, title, summary })
  useDocumentTitle()
  return null
}

function mountAt(route: string, title: string, summary?: string) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root!.render(
      createElement(MemoryRouter, { initialEntries: [route] }, createElement(Page, { route, title, summary })),
    ),
  )
}

// Scorecard 2026-12-02: tab titles carried the page's live summary as whole sentences
// ("Fixes · app · 6 bugs need you. 1 fix is being written. …"), cut off in the tab strip
// and out of step with the page body.
describe('useDocumentTitle', () => {
  it('shows the page and app only, never the live summary', () => {
    mountAt('/fixes', 'Fixes · demo-app', '6 bugs need you. 1 fix is being written. 12 bugs fixed in 30 days.')
    expect(document.title).toBe('Fixes · demo-app — Mushi Mushi')
  })

  it('clips a long page title so the app suffix stays visible', () => {
    const long = 'Submitting a report from the settings screen triggers an unexpected error for some users'
    mountAt('/reports/r1', long)
    const [page, suffix] = document.title.split(' — ')
    expect(suffix).toBe('Mushi Mushi')
    expect(page.length).toBeLessThanOrEqual(60)
    expect(page.endsWith('…')).toBe(true)
  })
})
