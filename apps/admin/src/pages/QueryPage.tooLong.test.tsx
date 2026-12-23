/**
 * @vitest-environment jsdom
 *
 * A data question over the limit is not sent: the page says so, and the text stays in the field.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sent: [] as string[], errors: [] as string[] }))
vi.mock('../lib/supabase', () => ({
  RESOLVED_EXTERNAL_API_URL: 'https://api.test',
  apiFetch: async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST') h.sent.push(path)
    return { ok: true, data: { sql: '', results: [], summary: 'fine' } }
  },
}))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, reload: () => {} }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'app-1' }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: () => {}, error: (_t: string, hint: string) => h.errors.push(hint) }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/PagePosture', () => ({ PagePosture: () => null, POSTURE_PRIORITY: {} }))

import { QueryPage } from './QueryPage'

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

it('says so, keeps the text, and sends it once it fits', async () => {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/query'] }, createElement(QueryPage))))
  const field = () => document.querySelector<HTMLTextAreaElement>('#query-composer')!
  const ask = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Ask →'))!.click())
  }
  await ask('q'.repeat(20_001))
  expect(h.errors).toEqual(['Your question is longer than 20,000 characters. Shorten it and try again.'])
  expect([field().value.length, h.sent]).toEqual([20_001, []])
  await ask('q'.repeat(20_000))
  expect([field().value, h.sent]).toEqual(['', ['/v1/admin/query']])
})
