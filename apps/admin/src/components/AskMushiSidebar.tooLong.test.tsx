/**
 * @vitest-environment jsdom
 *
 * A question over the limit is not sent: the panel says so, and the text stays in the field.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as string[])
vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/supabase', () => ({
  apiFetch: async (_path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') sent.push(init.body!)
    return { ok: true, data: { threads: [], reply: { kind: 'answer', text: 'fine' }, message: { content: 'fine' } } }
  },
}))
vi.mock('../lib/useTheme', () => ({ useTheme: () => ({ theme: 'light', resolved: 'light' }) }))
vi.mock('../lib/askMushiStream', () => ({ isAskMushiStreamingEnabled: () => false, openAskMushiStream: vi.fn() }))

import { AskMushiSidebar } from './AskMushiSidebar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const field = () => document.querySelector('textarea')!
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const send = () => act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send')!.click())
const alert = () => document.querySelector('[role="alert"]')?.textContent ?? null

it('says so, keeps the text, and sends it once it fits', async () => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(AskMushiSidebar, { open: true, onClose: () => {}, route: '/reports' }))))
  await type('q'.repeat(20_001))
  await send()
  expect(alert()).toBe('Your question is longer than 20,000 characters. Shorten it and try again.')
  expect([field().value.length, sent.length]).toEqual([20_001, 0])
  await type('q'.repeat(20_000))
  expect(alert()).toBeNull()
  await send()
  expect([field().value, sent.length]).toEqual(['', 1])
})
