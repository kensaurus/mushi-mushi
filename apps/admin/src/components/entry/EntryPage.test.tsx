/**
 * @vitest-environment jsdom
 *
 * The frame of the pages before and beside the console: one heading, its own scroller, a result that
 * is read out, and a wait that says when it takes long.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EntryFacts, EntryFoot, EntryPage, EntryWaiting } from './EntryPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const show = (node: ReturnType<typeof createElement>) => act(async () => root.render(node))

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

it('has one heading and reads out what happened, with the name of the product above it', async () => {
  await show(createElement(EntryPage, { title: 'Check your inbox', lead: 'We sent a link.', announce: 'status' }))
  expect([...host.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Check your inbox'])
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Check your inboxWe sent a link.')
  expect(host.textContent).toMatch(/^Mushi Mushi/)
})

it("leaves the name out on a page that speaks for somebody else's app", async () => {
  await show(createElement(EntryPage, { title: 'Payout setup', brand: false }))
  expect(host.textContent).toBe('Payout setup')
  expect(host.querySelector('img')).toBeNull()
})

it('scrolls by itself: the app shell clips a page taller than the screen', async () => {
  await show(createElement(EntryPage, { title: 'Long' }))
  expect(host.firstElementChild!.className).toMatch(/\boverflow-y-auto\b/)
})

it('keeps what to press at the foot of a phone, where the report launcher makes room for it', async () => {
  const button = createElement('button', null, 'Send again')
  await show(createElement(EntryPage, { title: 'Check your inbox', actions: button }))
  const foot = host.querySelector('button')!.parentElement!
  expect(foot.className).toMatch(/phone:sticky phone:bottom-0/)
  expect(foot.hasAttribute('data-launcher-clear')).toBe(false)

  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  await show(createElement(EntryFoot, null, button))
  expect(host.querySelector('button')!.parentElement!.getAttribute('data-launcher-clear')).toBe('foot')

  await show(createElement(EntryFoot, { afterText: true, children: button }))
  const after = host.querySelector('button')!.parentElement!
  expect(after.className).not.toContain('sticky')
  expect(after.hasAttribute('data-launcher-clear')).toBe(false)
  vi.unstubAllGlobals()
})

it('says after eight seconds that an answer takes longer than usual', async () => {
  vi.useFakeTimers()
  await show(createElement(EntryWaiting, { text: 'Confirming your email…' }))
  await act(async () => vi.advanceTimersByTime(7_900))
  expect(host.textContent).not.toContain('longer than usual')
  await act(async () => vi.advanceTimersByTime(200))
  expect(host.querySelector('[role="status"]')?.textContent).toContain('This takes longer than usual.')
})

it('pairs every label with its value', async () => {
  await show(createElement(EntryFacts, { items: [{ label: 'Sent to', value: 'sam@acme.example' }, { label: 'Expires', value: 'in 6 days' }] }))
  expect([...host.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt')?.textContent, d.querySelector('dd')?.textContent])).toEqual([
    ['Sent to', 'sam@acme.example'],
    ['Expires', 'in 6 days'],
  ])
})
