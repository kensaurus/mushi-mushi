/**
 * @vitest-environment jsdom
 *
 * "Copied" goes back to the label after a moment, and a button that is gone by then leaves no
 * timer behind: it ran after the page was torn down ("window is not defined", 2026-12-29).
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CopyPromptButton } from './CopyFixPromptButton'

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })
})
afterEach(() => vi.useRealTimers())

async function copied() {
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(createElement(CopyPromptButton, { text: 'x' })))
  const before = vi.getTimerCount()
  await act(async () => host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  // The root listens on its container, which is not in the document.
  expect(host.textContent).toContain('Copied')
  return { host, root, before }
}

it('says Copied, then its label again', async () => {
  const { host, root } = await copied()
  await act(async () => vi.advanceTimersByTime(1600))
  expect(host.textContent).toContain('Copy fix prompt')
  await act(async () => root.unmount())
})

it('leaves no timer when it goes away first', async () => {
  const { root, before } = await copied()
  expect(vi.getTimerCount()).toBeGreaterThan(before)
  await act(async () => root.unmount())
  expect(vi.getTimerCount()).toBe(before)
})
