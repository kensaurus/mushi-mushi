/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/CommandPalette.test.tsx
 * PURPOSE: B18 — the Cmd+K palette finds pages by plain or former names and
 *          finds bug reports by their words: typing searches the reports API
 *          (debounced, top 5), shows each report's title, and Enter opens the
 *          best result.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: api.apiFetch, supabase: {} }))
const ai = vi.hoisted(() => ({ ask: vi.fn(() => new Promise(() => {})) }))
vi.mock('../lib/paletteAssist', () => ({ sendPaletteAssist: ai.ask }))
vi.mock('../lib/pageContext', () => ({ usePageContext: () => null }))
const opened = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('../lib/recentEntities', () => ({ useRecentEntities: () => opened.list }))
const viewer = vi.hoisted(() => ({ isSuperAdmin: false, isOperator: false }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => viewer }))

import { CommandPalette } from './CommandPalette'
import { commandPalette } from '../lib/useCommandPalette'

let container: HTMLDivElement
let root: Root
let currentPath = ''

function PathProbe() {
  const at = useLocation()
  currentPath = `${at.pathname}${at.search}${at.hash}`
  return null
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function render() {
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/dashboard'] },
        createElement(CommandPalette),
        createElement(Routes, null, createElement(Route, { path: '*', element: createElement(PathProbe) })),
      ),
    )
  })
  await act(async () => {
    commandPalette.open()
  })
}

function input(): HTMLInputElement {
  const el = document.querySelector('input[cmdk-input]') as HTMLInputElement | null
  if (!el) throw new Error('palette input not rendered')
  return el
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  api.apiFetch.mockReset()
  ai.ask.mockClear()
  opened.list = []
  window.localStorage.clear()
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.startsWith('/v1/admin/reports')) {
      return {
        ok: true,
        data: {
          total: 1,
          reports: [
            {
              id: 'r-1',
              summary: 'Checkout button does nothing on Safari',
              description: 'when I click pay nothing happens',
              category: 'bug',
              severity: 'high',
              status: 'new',
              project_name: 'Acme Shop',
              bug_state: { state: 'needs_you', label: 'Needs you' },
            },
          ],
        },
      }
    }
    return { ok: true, data: { fixes: [] } }
  })
})

afterEach(() => {
  act(() => commandPalette.close())
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const rows = () => [...document.querySelectorAll('[cmdk-item]')].map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
const headings = () => [...document.querySelectorAll('[cmdk-group-heading]')].map((el) => el.textContent)
const type = async (text: string, wait = 0) => {
  await act(async () => typeInto(input(), text))
  if (wait) await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
}
const press = (key: string) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await vi.advanceTimersByTimeAsync(10)
  })
const noBugs = () => api.apiFetch.mockImplementation(async (path: string) => ({ ok: true, data: path.startsWith('/v1/admin/reports') ? { reports: [] } : { fixes: [] } }))

describe('CommandPalette search', () => {
  it('opens the AI keys tab for "api key", not Settings in general', async () => {
    await render()
    await act(async () => typeInto(input(), 'api key'))
    expect(rows()[0]).toContain('AI keys')
    expect(rows()[0]).toContain('Settings › AI keys')
    await press('Enter')
    expect(currentPath).toBe('/settings?tab=byok')
  })

  // Console sweep 2026-10-28: each of these answered "Nothing matches" or
  // opened the wrong page ("prs" → Connect, "testers" → Spam & abuse).
  it.each([
    ['sign out', 'Sign out'],
    ['log out', 'Sign out'],
    ['keyboard shortcuts', 'Keyboard shortcuts'],
    ['workers', 'Fix progress'],
    ['prs', 'Pull requests'],
    ['testers', 'Thank-you points'],
    ['fresh eyes', 'First visit test'],
    ['delete project', 'Manage apps'],
  ])('finds what "%s" means', async (query, label) => {
    await render()
    await act(async () => typeInto(input(), query))
    const items = [...document.querySelectorAll('[cmdk-item]')].map((el) => el.textContent ?? '')
    expect(items[0]).toContain(label)
  })

  it('searches reports after a pause, shows titles, and Enter opens the best result', async () => {
    await render()
    await act(async () => typeInto(input(), 'checkout'))
    // Debounced: nothing sent while typing.
    expect(api.apiFetch).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    const reportCall = api.apiFetch.mock.calls.find(([p]) => String(p).startsWith('/v1/admin/reports'))
    expect(reportCall?.[0]).toBe('/v1/admin/reports?q=checkout&limit=5&sort=created_at&dir=desc')
    expect(document.body.textContent).toContain('Checkout button does nothing on Safari')

    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(currentPath).toBe('/reports/r-1')
  })
})

describe('CommandPalette role gating (QA #72)', () => {
  afterEach(() => {
    viewer.isSuperAdmin = false
    viewer.isOperator = false
  })

  const pageLabels = () =>
    [...document.querySelectorAll('[cmdk-item]')].map((el) => el.textContent ?? '')

  it('hides operator and super-admin pages from everyone else', async () => {
    await render()
    await act(async () => typeInto(input(), 'growth'))
    expect(pageLabels().some((t) => t.includes('Growth'))).toBe(false)
    await act(async () => typeInto(input(), 'all users'))
    expect(pageLabels().some((t) => t.includes('All users'))).toBe(false)
  })

  it('lists them for the people who can open them', async () => {
    viewer.isOperator = true
    viewer.isSuperAdmin = true
    await render()
    await act(async () => typeInto(input(), 'growth'))
    expect(pageLabels().some((t) => t.includes('Growth'))).toBe(true)
  })
})

describe('what a search shows', () => {
  it('opens a tab inside a page, says where it is and marks the words', async () => {
    await render()
    await type('app stores')
    expect(rows()[0]).toMatch(/^App stores .*What went live › App stores$/)
    expect([...document.querySelectorAll('[cmdk-item]')[0]!.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['App', 'store'])
    await press('Enter')
    expect(currentPath).toBe('/releases?tab=store')
  })

  it('lists one address once', async () => {
    await render()
    await type('slack')
    const to = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].map((el) => el.dataset.to)
    expect(to.length).toBe(new Set(to).size)
  })

  it('puts bugs that arrive late below the pages, with their app and state, and keeps the chosen row', async () => {
    await render()
    await type('billing')
    const before = rows()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    const after = rows()
    expect(after.slice(0, before.length)).toEqual(before)
    expect(after.at(-1)).toContain('Acme Shop')
    expect(after.at(-1)).toContain('Your call')
    expect(document.querySelector('[cmdk-item][data-selected="true"]')?.textContent).toContain('Billing')
    expect(headings()).toEqual(['Pages and settings', 'Bugs'])
  })

  it('never shows the bugs of the words before', async () => {
    await render()
    await type('checkout', 300)
    expect(rows()[0]).toContain('Checkout button')
    await type('checkout zz')
    expect(rows().some((r) => r.includes('Checkout button'))).toBe(false)
  })

  it('looks a pasted bug title up', async () => {
    await render()
    await type('Checkout button does nothing on Safari', 300)
    expect(rows()[0]).toContain('Checkout button does nothing on Safari')
  })

  it('says when bugs could not be searched, and does not call that "nothing"', async () => {
    api.apiFetch.mockImplementation(async () => ({ ok: false, error: { message: 'down' } }))
    await render()
    await type('frobnicate', 300)
    expect(document.body.textContent).toContain('Bugs and fixes could not be searched')
    expect(document.body.textContent).not.toContain('Nothing here matches')
  })
})

describe('Ask Mushi costs money', () => {
  it.each(['connect slack', 'set up with one prompt', 'install sdk', 'how do I connect slack?'])('Enter on "%s" opens a place and does not ask', async (words) => {
    await render()
    await type(words)
    await press('Enter')
    expect(ai.ask).not.toHaveBeenCalled()
    expect(currentPath).not.toBe('/dashboard')
  })

  it('is not under Enter while bugs are still looked up', async () => {
    noBugs()
    await render()
    await type('frobnicate')
    expect(rows()).toEqual([])
    await press('Enter')
    expect(ai.ask).not.toHaveBeenCalled()
  })

  it('offers the closest places first when nothing matches, then Ask with the words ready', async () => {
    noBugs()
    await render()
    await type('slack frobnicate', 300)
    expect(document.body.textContent).toContain('Nothing here matches “slack frobnicate”')
    expect(rows()[0]).toMatch(/^Connect Slack/)
    expect(rows().some((r) => r.startsWith('Bug alerts in Slack'))).toBe(false)
    expect(rows().at(-1)).toContain('Ask Mushi: slack frobnicate')
    expect(ai.ask).not.toHaveBeenCalled()
    await act(async () => [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].at(-1)!.click())
    expect(ai.ask).toHaveBeenCalledTimes(1)
  })

  it('shows what people do most when not even one word is known', async () => {
    noBugs()
    await render()
    await type('frobnicate', 300)
    expect(headings()).toEqual(['What people do most', 'Ask'])
  })

  it('asks a question when its row is picked with Enter', async () => {
    await render()
    await type('why is everything purple?')
    expect(rows()).toEqual(['Ask Mushi: why is everything purple? AI answer'])
    await press('Enter')
    expect(ai.ask).toHaveBeenCalledTimes(1)
  })
})

describe('nothing typed', () => {
  it('shows what was opened last, then what people do most, and not every page', async () => {
    window.localStorage.setItem('mushi:palette:recent:v1', JSON.stringify(['nav:billing', 'tab:/releases?tab=store', 'gone']))
    opened.list = [{ kind: 'report', id: 'r-9', label: 'Cart total is wrong', url: '/reports/r-9', at: Date.now() }]
    root.unmount()
    root = createRoot(container)
    await render()
    expect(headings()).toEqual(['Opened last', 'What people do most'])
    expect(rows().slice(0, 3).map((r) => r.split(' ')[0])).toEqual(['Billing', 'App', 'Cart'])
    expect(rows().length).toBeLessThan(16)
  })

  it('remembers a tab that was opened', async () => {
    await render()
    await type('app stores')
    await press('Enter')
    expect(JSON.parse(window.localStorage.getItem('mushi:palette:recent:v1')!)).toEqual(['tab:/releases?tab=store'])
  })
})

describe('the panel', () => {
  it('is a dialog called Search', async () => {
    await render()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-label')).toBe('Search')
    expect(document.body.textContent).not.toContain('Command palette')
  })

  it('gives the focus back when it is closed', async () => {
    const button = document.body.appendChild(document.createElement('button'))
    button.focus()
    await render()
    expect(document.activeElement).toBe(input())
    await press('Escape')
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(document.activeElement).toBe(button)
    button.remove()
  })

  it('switches the theme from what is on screen', async () => {
    document.documentElement.setAttribute('data-theme', 'dark')
    await render()
    await type('light theme')
    await press('Enter')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  })
})

describe('@ and /', () => {
  it('shows only the names for an @, and Enter writes the first one', async () => {
    api.apiFetch.mockImplementation(async (path: string) => ({ ok: true, data: path.includes('/mentions') ? { mentions: [{ kind: 'page', id: '/billing', label: 'Billing', sublabel: 'Page' }] } : {} }))
    await render()
    await type('@bil', 300)
    expect(rows()).toEqual(['Billing Page'])
    await press('Enter')
    expect(input().value).toContain('@page:/billing')
    expect(ai.ask).not.toHaveBeenCalled()
  })

  it('shows only commands for a /', async () => {
    await render()
    await type('/')
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().every((r) => r.startsWith('/'))).toBe(true)
    expect(headings()).toEqual(['Commands'])
  })
})

describe('what a screen reader hears', () => {
  const said = () => document.querySelector('[role="dialog"] [role="status"]')?.textContent

  it('says it is looking, then how many there are', async () => {
    await render()
    await type('checkout')
    expect(said()).toBe('Looking through bugs and fixes…')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(said()).toMatch(/^\d+ results?$/)
  })

  it('says when nothing matches', async () => {
    noBugs()
    await render()
    await type('frobnicate', 300)
    expect(said()).toBe('Nothing here matches “frobnicate”.')
  })
})

describe('focus after search', () => {
  it('stays in the sign-out dialog that search opened', async () => {
    const button = document.body.appendChild(document.createElement('button'))
    button.focus()
    await render()
    await type('sign out')
    await press('Enter')
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => d.getAttribute('aria-label') !== 'Search')
    expect(dialog).toBeTruthy()
    expect(dialog!.contains(document.activeElement)).toBe(true)
    button.remove()
  })

  it('scrolls to a setting that is picked again', async () => {
    const part = document.body.appendChild(document.createElement('div'))
    part.id = 'slack'
    part.scrollIntoView = vi.fn()
    window.history.replaceState(null, '', '/settings?tab=general#slack')
    await render()
    await type('connect slack')
    await press('Enter')
    expect(part.scrollIntoView).toHaveBeenCalled()
    window.history.replaceState(null, '', '/')
    part.remove()
  })
})
