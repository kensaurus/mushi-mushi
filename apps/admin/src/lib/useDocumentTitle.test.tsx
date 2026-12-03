/**
 * @vitest-environment jsdom
 */

/**
 * A URL the console does not have used the product title
 * ("Mushi Mushi — the bug button…"), so every missing page looked like
 * every other untitled tab. It now says which page is open.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { usePublishPageContext } from './pageContext'
import { useDocumentTitle } from './useDocumentTitle'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PRODUCT_TITLE = 'Mushi Mushi — the bug button for apps built with AI'

function Harness({ title }: { title?: string }) {
  usePublishPageContext(title ? { route: '/users', title } : null)
  useDocumentTitle()
  return null
}

let container: HTMLDivElement
let root: Root

async function mount(path: string, title?: string) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Harness, { title })))
  })
  // The hook writes the title on the next frame.
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
  })
}

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('useDocumentTitle', () => {
  it('names a missing page instead of the generic product title', async () => {
    document.title = PRODUCT_TITLE
    await mount('/this-page-does-not-exist')
    expect(document.title).toBe('Page not found — Mushi Mushi')
  })

  it('keeps a known page on its registry name', async () => {
    await mount('/reports')
    expect(document.title).toBe('Bugs — Mushi Mushi')
  })

  it('adds the hub view after the page name', async () => {
    await mount('/team?view=billing')
    expect(document.title).toBe('Team · Billing — Mushi Mushi')
  })

  it('leaves a consent page on the product title', async () => {
    document.title = PRODUCT_TITLE
    await mount('/mcp-auth')
    expect(document.title).toBe(PRODUCT_TITLE)
  })

  it('uses a super-admin page title when that page publishes one', async () => {
    await mount('/users', 'All users')
    expect(document.title).toBe('All users — Mushi Mushi')
  })

  it('does not name a super-admin page that has not published', async () => {
    document.title = PRODUCT_TITLE
    await mount('/users')
    expect(document.title).toBe('Page not found — Mushi Mushi')
  })
})
