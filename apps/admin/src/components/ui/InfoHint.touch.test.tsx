/**
 * @vitest-environment jsdom
 */

/**
 * An (i) is reachable on touch (owner's console audit, 2026-12-16): a phone has no hover, and iOS
 * does not focus a tapped button, so the explanation used to stay out of reach. A tap opens it at
 * once and keeps it open; a tap elsewhere or Escape closes it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InfoHint } from './fields'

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

const tip = () => document.body.querySelector('[role="tooltip"]')

describe('InfoHint on touch', () => {
  it('opens on a tap with no hover, stays open, and closes on a tap elsewhere', () => {
    act(() => root.render(createElement('div', null, createElement(InfoHint, { content: 'Counted over 30 days.' }), createElement('p', { id: 'away' }, 'elsewhere'))))
    expect(tip()).toBeNull()
    const button = container.querySelector('button')!
    act(() => button.click())
    expect(tip()?.textContent).toBe('Counted over 30 days.')
    act(() => document.getElementById('away')!.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(tip()).toBeNull()
  })

  it('a second tap and Escape close it', () => {
    act(() => root.render(createElement(InfoHint, { content: 'Why this number.' })))
    const button = container.querySelector('button')!
    act(() => button.click())
    expect(tip()).not.toBeNull()
    act(() => button.click())
    expect(tip()).toBeNull()
    act(() => button.click())
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(tip()).toBeNull()
  })
})
