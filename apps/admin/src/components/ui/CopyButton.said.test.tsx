/**
 * @vitest-environment jsdom
 */
/**
 * FILE: apps/admin/src/components/ui/CopyButton.said.test.tsx
 * PURPOSE: The shared copy button answers both ways: copied, and refused by the browser.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CopyButton } from './fields'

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
})

async function press(writeText: () => Promise<void>): Promise<string | null> {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  act(() => root.render(createElement(CopyButton, { value: 'mushi upgrade', label: 'Copy the command' })))
  const button = host.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe('Copy the command')
  await act(async () => button.click())
  return button.getAttribute('aria-label')
}

describe('CopyButton, after a press', () => {
  it('says it copied', async () => {
    expect(await press(vi.fn(async () => {}))).toBe('Copied')
  })

  it('says when the browser refused, instead of looking dead', async () => {
    expect(await press(vi.fn().mockRejectedValue(new Error('denied')))).toBe('Your browser blocked the copy. Try again.')
  })
})
