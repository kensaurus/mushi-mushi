/**
 * @vitest-environment jsdom
 *
 * A question over the limit is not sent from Cmd+K: it says so, and the text is still in the field.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({ apiFetch: async () => ({ ok: true, data: { reports: [], fixes: [] } }), supabase: {} }))
vi.mock('../lib/paletteAssist', () => ({ sendPaletteAssist: vi.fn() }))
vi.mock('../lib/pageContext', () => ({ usePageContext: () => null }))
vi.mock('../lib/recentEntities', () => ({ useRecentEntities: () => [] }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isSuperAdmin: false, isOperator: false }) }))

import { CommandPalette } from './CommandPalette'
import { sendPaletteAssist } from '../lib/paletteAssist'
import { commandPalette } from '../lib/useCommandPalette'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => commandPalette.close())
  act(() => root.unmount())
  host.remove()
})

const field = () => document.querySelector<HTMLInputElement>('input[cmdk-input]')
/** The two panels change places over some animation frames. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 150 && !done(); i++) await act(async () => new Promise<void>((r) => setTimeout(r, 20)))
}

it('says so without sending it, and the text is still in the field', async () => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(CommandPalette))))
  await act(async () => commandPalette.open())
  const text = 'how '.repeat(5_001).trim()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text)
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((i) => i.textContent?.startsWith('Ask Mushi:'))!.click())
  await until(() => !field())
  expect(document.body.textContent).toContain('Your question is longer than 20,000 characters. Shorten it and try again.')
  expect(sendPaletteAssist).not.toHaveBeenCalled()
  await act(async () => [...document.querySelectorAll('button')].find((b) => /back/i.test(`${b.textContent} ${b.getAttribute('aria-label')}`))!.click())
  await until(() => !!field())
  expect(field()!.value).toBe(text)
})
