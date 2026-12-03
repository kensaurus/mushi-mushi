/**
 * @vitest-environment jsdom
 */

/**
 * The top-bar breadcrumb named a cycle section the flat sidebar no longer
 * shows: Home read "Bugs › Home", Bugs "Bugs › Bugs", Content checks
 * "Verify › Content checks" (console sweep, 2026-10-28). It now follows the
 * sidebar.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { usePublishPageContext } from '../lib/pageContext'
import { ChromeBreadcrumb } from './ChromeBreadcrumb'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function NamedCrumb({ title }: { title: string }) {
  usePublishPageContext({ route: '/users', title })
  return createElement(ChromeBreadcrumb)
}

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

async function trailAt(path: string): Promise<string> {
  await act(async () => {
    root.render(createElement(MemoryRouter, { key: path, initialEntries: [path] }, createElement(ChromeBreadcrumb)))
  })
  return (container.querySelector('nav')?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

describe('ChromeBreadcrumb', () => {
  it('shows a core page on its own', async () => {
    expect(await trailAt('/dashboard')).toBe('Home')
    expect(await trailAt('/reports')).toBe('Bugs')
    expect(await trailAt('/settings')).toBe('Settings')
    // Live walk 2026-12-01: Screens read "Verify › Screens".
    expect(await trailAt('/screens')).toBe('Screens')
    expect(await trailAt('/connect')).toBe('Connect')
  })

  it('puts a sub-page under the page the sidebar lists it under', async () => {
    expect(await trailAt('/portfolio?view=apps')).toBe('Apps›Overview')
    expect(await trailAt('/portfolio?view=users')).toBe('Apps›User activity')
    expect(await trailAt('/content')).toBe('Checks›Content checks')
    expect(await trailAt('/team?view=billing')).toBe('Team›Billing')
  })

  it('keeps the More pages group for pages outside the core list', async () => {
    expect(await trailAt('/graph')).toBe('Find & sort bugs›Bug clusters')
  })

  it('names a page it does not know, instead of a generic Console crumb', async () => {
    // A missing URL used to read "Console", the same crumb as several real
    // routes, so the tab location did not say which page was open.
    expect(await trailAt('/this-page-does-not-exist')).toBe('Page not found')
    expect(await trailAt('/does-not-exist')).toBe('Page not found')
    // The super-admin directory uses the same crumb until it publishes its name.
    expect(await trailAt('/users')).toBe('Page not found')
  })

  it('keeps Console on a redirect that is still a real address', async () => {
    expect(await trailAt('/billing')).toBe('Console')
  })

  it('uses the name a hidden page publishes', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/users'] }, createElement(NamedCrumb, { title: 'All users' })))
    })
    expect((container.querySelector('nav')?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('All users')
  })
})
