/**
 * @vitest-environment jsdom
 *
 * A model that answers a streamed question with our reply object
 * ({"kind":"answer","text":…}): the panel shows the text in it, from the
 * first piece on, and sends that text back with the next question.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AskMushiStreamHandlers } from '../lib/askMushiStream'
import type { AskMushiSendBody } from '../lib/askMushiTypes'

const streams = vi.hoisted(() => [] as Array<{ body: unknown; on: unknown }>)
vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/supabase', () => ({ apiFetch: async () => ({ ok: true, data: { threads: [] } }) }))
vi.mock('../lib/useTheme', () => ({ useTheme: () => ({ theme: 'light', resolved: 'light' }) }))
vi.mock('../lib/askMushiStream', () => ({
  isAskMushiStreamingEnabled: () => true,
  openAskMushiStream: async (body: unknown, on: unknown) => {
    streams.push({ body, on })
    return { cancel: () => {} }
  },
}))

import { AskMushiSidebar } from './AskMushiSidebar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function ask(question: string) {
  const box = document.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, question)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  return streams.at(-1) as { body: AskMushiSendBody; on: AskMushiStreamHandlers }
}
const answer = () => document.querySelector('[data-ai-generated="true"]')!.textContent

it('shows the text of a reply object while it arrives, and asks on with that text', async () => {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AskMushiSidebar, { open: true, onClose: () => {}, route: '/reports' })))
  })
  const first = await ask('Why does it fail?')
  for (const piece of ['```json\n{"ki', 'nd": "answer", "te', 'xt": "Because of **X**.\\nSee', ' line 4."}\n```']) {
    act(() => first.on.onDelta(piece))
    expect(answer()).not.toMatch(/kind|\{|```/)
  }
  act(() => first.on.onDone())
  expect(answer()).toContain('Because of **X**.\nSee line 4.')

  const second = await ask('And then?')
  expect(second.body.messages.map((m) => m.content)).toEqual(['Why does it fail?', 'Because of **X**.\nSee line 4.', 'And then?'])
})
