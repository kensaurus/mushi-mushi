/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/useCommandPalette', () => ({ useCommandPalette: () => ({ open: vi.fn() }) }))

import { SearchButton } from './SearchButton'
import { searchButtonLabel } from '../lib/searchButtonLabel'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** axe's comparison (label-content-name-mismatch): punctuation dropped, spaces folded, lower case. */
const curate = (s: string) => s.toLowerCase().replace(/[()[\]{}.,:;!?'"]/g, '').replace(/\s+/g, ' ').trim()

describe('SearchButton', () => {
  // Screens check 2026-12-11 (r8): one serious label-content-name-mismatch on every page. From xl the
  // button shows "Search Ctrl K" and its name was "Search".
  it('its accessible name contains every word it shows, keycaps included', () => {
    act(() => root.render(createElement(SearchButton)))
    const button = host.querySelector('button')!
    const shown = [...button.querySelectorAll('span, kbd')].filter((el) => el.children.length === 0).map((el) => el.textContent ?? '').join(' ')
    expect(curate(shown)).toBe('search ctrl k')
    expect(curate(button.getAttribute('aria-label') ?? '')).toContain(curate(shown))
    expect(curate(searchButtonLabel(true))).toContain('search ⌘ k')
  })
})
