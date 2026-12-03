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

const PRODUCT_TITLE = 'Mushi Mushi — the bug button for apps built with AI'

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

type Published = { route: string; title: string; summary?: string } | null

/** `context` is what the page publishes; `null` publishes nothing. */
function Page({ context }: { context: Published }) {
  usePublishPageContext(context)
  useDocumentTitle()
  return null
}

function mount(path: string, context: Published = null) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() =>
    root!.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Page, { context }))),
  )
}

// Scorecard 2026-12-02: tab titles carried the page's live summary as whole sentences
// ("Fixes · app · 6 bugs need you. 1 fix is being written. …"), cut off in the tab strip
// and out of step with the page body.
describe('useDocumentTitle', () => {
  it('shows the page and app only, never the live summary', () => {
    mount('/fixes', { route: '/fixes', title: 'Fixes · demo-app', summary: '6 bugs need you. 1 fix is being written. 12 bugs fixed in 30 days.' })
    expect(document.title).toBe('Fixes · demo-app — Mushi Mushi')
  })

  it('clips a long page title so the app suffix stays visible', () => {
    const long = 'Submitting a report from the settings screen triggers an unexpected error for some users'
    mount('/reports/r1', { route: '/reports/r1', title: long })
    const [page, suffix] = document.title.split(' — ')
    expect(suffix).toBe('Mushi Mushi')
    expect(page.length).toBeLessThanOrEqual(60)
    expect(page.endsWith('…')).toBe(true)
  })
})

// A URL the console does not have used the product title ("Mushi Mushi — the bug button…"),
// so every missing page looked like every other untitled tab. It now says which page is open.
describe('useDocumentTitle route fallbacks', () => {
  it('names a missing page instead of the generic product title', () => {
    document.title = PRODUCT_TITLE
    mount('/this-page-does-not-exist')
    expect(document.title).toBe('Page not found — Mushi Mushi')
  })

  it('keeps a known page on its registry name', () => {
    mount('/reports')
    expect(document.title).toBe('Bugs — Mushi Mushi')
  })

  it('adds the hub view after the page name', () => {
    mount('/team?view=billing')
    expect(document.title).toBe('Team · Billing — Mushi Mushi')
  })

  it('leaves a consent page on the product title', () => {
    document.title = PRODUCT_TITLE
    mount('/mcp-auth')
    expect(document.title).toBe(PRODUCT_TITLE)
  })

  it('uses a super-admin page title when that page publishes one', () => {
    mount('/users', { route: '/users', title: 'All users' })
    expect(document.title).toBe('All users — Mushi Mushi')
  })

  it('does not name a super-admin page that has not published', () => {
    document.title = PRODUCT_TITLE
    mount('/users')
    expect(document.title).toBe('Page not found — Mushi Mushi')
  })
})
