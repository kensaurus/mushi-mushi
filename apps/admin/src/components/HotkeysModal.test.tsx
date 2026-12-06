/**
 * @vitest-environment jsdom
 *
 * Owner 2026-12-06 (overlays): the Shortcuts modal was a scroll of bordered lists with a description
 * under most rows and a prose "Tips" group. It is a compact cheatsheet: "action → keys", grouped under
 * headings, no descriptions under rows (a row's note is its tooltip), no row borders, search kept.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HotkeysModal } from './HotkeysModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

async function open(path = '/reports') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(HotkeysModal, { open: true, onClose: () => {} })))
  })
}

describe('Shortcuts modal', () => {
  it('lists "action → keys" in two columns, one line each, with no borders or notes under rows', async () => {
    await open()
    const groups = document.querySelector('[data-testid="hotkeys-groups"]')!
    expect(groups.className).toContain('md:grid-cols-2')
    const rows = [...document.querySelectorAll('[data-testid="hotkey-row"]')]
    expect(rows.length).toBeGreaterThan(10)
    for (const r of rows) {
      expect([...r.children].map((c) => c.tagName)).toEqual(['DT', 'DD'])
      expect(r.querySelector('dd kbd, dd [class*="kbd"], dd span')).not.toBeNull()
    }
    // Keycaps are keys, not boxes.
    const boxed = [...groups.querySelectorAll('*')].filter((el) => el.tagName !== 'KBD' && !el.closest('kbd') && /(^|\s)(border|divide-y)(\s|$)/.test(el.getAttribute('class') ?? ''))
    expect(boxed.map((el) => el.getAttribute('class'))).toEqual([])
    // Notes are tooltips, not lines.
    expect(document.body.textContent).not.toContain('Opens a side drawer without leaving the list.')
    expect(rows.some((r) => r.getAttribute('title') === 'Opens a side drawer without leaving the list.')).toBe(true)
    expect(document.body.textContent).not.toMatch(/Tips|Missing a shortcut/)
    // The page's own group leads.
    expect(groups.querySelector('h3')!.textContent).toBe('On this page: Reports — bug queue')
  })

  it('search still filters', async () => {
    await open('/')
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Toggle focus')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rows = [...document.querySelectorAll('[data-testid="hotkey-row"]')].map((r) => r.querySelector('dt')!.textContent)
    expect(rows).toEqual(['Toggle focus mode'])
  })

  // The 390 px re-check (lead 2026-12-06): the search field is a 40 px target on a phone.
  it('gives the search field a phone-sized target', async () => {
    await open()
    expect(document.querySelector('input[type="search"]')!.className).toContain('max-sm:min-h-10')
  })
})
