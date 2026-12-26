/**
 * @vitest-environment jsdom
 *
 * A part of a page that breaks says so in its own place (the shared Section): its neighbours stay, the
 * error is reported once, and Retry brings the part back. What can't be shown never reads as fine.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }))
vi.mock('@sentry/react', () => ({ captureException }))

import { ErrorBoundary } from '../ErrorBoundary'
import { Card, Section } from '../ui'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let error: Error | null
const Findings = () => {
  if (error) throw error
  return createElement('p', null, '3 open findings')
}
const page = () =>
  act(async () =>
    root.render(
      createElement(MemoryRouter, null,
        createElement(ErrorBoundary, { source: 'route' } as never,
          createElement(Section, { title: 'Findings' } as never, createElement(Findings)),
          createElement(Section, { title: 'Money' } as never, 'Spent $4')))),
  )

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  captureException.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

it('leaves its neighbours alone, reports once, and comes back on Retry', async () => {
  error = new Error('x is undefined')
  await page()
  const part = host.querySelector('[data-testid="part-not-shown"]')!
  expect(part.textContent).toContain("Couldn't show this part.")
  // No number and no "all clear" in its place.
  expect(part.textContent).not.toMatch(/\d|clear|nothing|none|fine/i)
  expect([...host.querySelectorAll('h2, h3')].map((h) => h.textContent)).toEqual(['Findings', 'Money'])
  expect(host.textContent).toContain('Spent $4')
  expect(captureException).toHaveBeenCalledTimes(1)
  expect(captureException.mock.calls[0]![1]).toMatchObject({ tags: { source: 'panel-error-boundary', panel: 'Findings' } })

  error = null
  await act(async () => part.querySelector('button')!.click())
  expect(host.textContent).toContain('3 open findings')
  expect(host.querySelector('[data-testid="part-not-shown"]')).toBeNull()
})

it('a Card that stands alone does the same: it never says its id, and Retry is not a click on the card', async () => {
  const opened = vi.fn()
  error = new Error('x is undefined')
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Card, { id: 'ci-queue', onClick: opened } as never, createElement(Findings)), createElement(Card, null as never, 'Spent $4'))))
  expect(host.querySelectorAll('[data-testid="part-not-shown"]')).toHaveLength(1)
  expect(host.querySelector('[data-testid="part-not-shown"]')!.textContent).toContain("Couldn't show this part.")
  expect(host.textContent).not.toContain('ci-queue')
  expect(host.textContent).toContain('Spent $4')
  expect(captureException).toHaveBeenCalledTimes(1)
  await act(async () => host.querySelector('button')!.click())
  expect(opened).not.toHaveBeenCalled()
})

it('leaves code that did not download to the page, which loads it again', async () => {
  error = new TypeError('Failed to fetch dynamically imported module: https://x.test/assets/a.js')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await page()
  expect(host.querySelector('[data-testid="part-not-shown"]')).toBeNull()
  expect(host.textContent).toContain('did not load')
  expect(captureException).not.toHaveBeenCalled()
})
