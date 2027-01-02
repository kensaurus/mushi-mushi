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
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { usePublishPageContext } from '../lib/pageContext'
import { ChromeBreadcrumb, resetBugPageOrigin } from './ChromeBreadcrumb'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function NamedCrumb({ title }: { title: string }) {
  usePublishPageContext({ route: '/users', title })
  return createElement(ChromeBreadcrumb)
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  resetBugPageOrigin()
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
    // ADR 0168: the menu already says the step, so a step's page is one crumb.
    expect(await trailAt('/screens')).toBe('Screen scores')
    expect(await trailAt('/checks')).toBe('All checks in one list')
    expect(await trailAt('/rewards')).toBe('Thank-you points')
    expect(await trailAt('/releases')).toBe('What went live')
    expect(await trailAt('/journeys')).toBe('Where people get stuck')
    expect(await trailAt('/graph')).toBe('Same bug, many reports')
    expect(await trailAt('/security')).toBe('Is it safe to ship?')
    expect(await trailAt('/explore')).toBe('Code map')
    expect(await trailAt('/health?view=code')).toBe('App weight')
  })

  // ADR 0173: colour alone never says where you are, the menu's number stands before the name.
  it("starts with the step's number, and with none where there is no step", async () => {
    const numberAt = async (path: string) => (await trailAt(path), container.querySelector('[data-number]')?.getAttribute('data-number') ?? null)
    expect(await numberAt('/reports')).toBe('1')
    expect(await numberAt('/fixes')).toBe('2')
    expect(await numberAt('/security')).toBe('3')
    expect(await numberAt('/releases')).toBe('4')
    expect(await numberAt('/screens')).toBe('5')
    expect(await numberAt('/dashboard')).toBeNull()
    expect(await numberAt('/settings')).toBeNull()
  })

  it('puts a page of Home or Settings, which are no steps, under its place', async () => {
    expect(await trailAt('/portfolio?view=apps')).toBe('All apps›Overview')
    expect(await trailAt('/portfolio?view=users')).toBe('All apps›User activity')
    expect(await trailAt('/portfolio')).toBe('Home›All apps')
    expect(await trailAt('/connect')).toBe('Settings›Connect')
    expect(await trailAt('/team?view=billing')).toBe('Team›Billing')
  })

  // ADR 0148: Operator is a section, not a page, so an operator page names no parent; a builder who
  // opens /ci or /health by link must not see the word.
  it('names no Operator parent for an operator page', async () => {
    expect(await trailAt('/ci')).toBe('Console›CI runners')
    expect(await trailAt('/queue')).not.toContain('Operator')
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
    // The page's name is what a screen reader jumps to (2027-01-02: the only first-level heading was the brand).
    expect([...container.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['All users'])
  })

  // ADR 0131, live walk 2026-12-08 finding 6: a bug opened from the Fixes queue read
  // "Find & sort bugs › Bug report", a section name with no link, so the way back went nowhere.
  describe('a bug page goes back where the person came from', () => {
    function Go({ to }: { to: string }) {
      const navigate = useNavigate()
      return createElement('button', { type: 'button', onClick: () => navigate(to) }, 'go')
    }
    async function openFrom(start: string, ...steps: string[]): Promise<{ text: string; href: string | null }> {
      await act(async () => {
        root.render(createElement(MemoryRouter, { key: [start, ...steps].join('>'), initialEntries: [start] }, createElement(ChromeBreadcrumb), ...steps.map((to) => createElement(Go, { key: to, to }))))
      })
      for (let i = 0; i < steps.length; i++) {
        await act(async () => (container.querySelectorAll('button')[i] as HTMLButtonElement).click())
      }
      const nav = container.querySelector('nav')!
      return { text: (nav.textContent ?? '').replace(/\s+/g, ' ').trim(), href: nav.querySelector('a')?.getAttribute('href') ?? null }
    }

    it('to Bugs by default, as a link', async () => {
      expect(await trailAt('/reports/r1')).toBe('Bugs›Bug report')
      expect(container.querySelector('nav a')!.getAttribute('href')).toBe('/reports')
    })

    it('to the Fixes queue from a link that says so, even after a reload', async () => {
      expect(await trailAt('/reports/r1?from=fixes&project=p1')).toBe('Fixes›Bug report')
      expect(container.querySelector('nav a')!.getAttribute('href')).toBe('/fixes')
    })

    it('to the Fixes view the person left, and it stays while they open a related bug', async () => {
      expect(await openFrom('/fixes?view=attempts', '/reports/r1')).toEqual({ text: 'Fixes›Bug report', href: '/fixes?view=attempts' })
      resetBugPageOrigin()
      expect(await openFrom('/fixes', '/reports/r1', '/reports/r2')).toEqual({ text: 'Fixes›Bug report', href: '/fixes' })
    })

    it('to Bugs from anywhere else', async () => {
      expect(await openFrom('/reports', '/reports/r1')).toEqual({ text: 'Bugs›Bug report', href: '/reports' })
      resetBugPageOrigin()
      expect(await openFrom('/fixes', '/dashboard', '/reports/r1')).toEqual({ text: 'Bugs›Bug report', href: '/reports' })
    })
  })
})
