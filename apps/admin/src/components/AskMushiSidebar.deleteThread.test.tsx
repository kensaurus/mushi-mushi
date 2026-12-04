/**
 * @vitest-environment jsdom
 *
 * Ask Mushi history: a person deletes a thread from the History list, after a
 * confirm step. Only their own messages go (DELETE /v1/admin/ask-mushi/threads/:id).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; method: string }>)
const store = vi.hoisted(() => ({
  threads: [] as Array<{ threadId: string; title: string; lastAt: string; messageCount: number; totalCostUsd: number }>,
}))
vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/supabase', () => ({
  apiFetch: async (path: string, init?: { method?: string }) => {
    calls.push({ path, method: init?.method ?? 'GET' })
    if (init?.method === 'DELETE') {
      const id = path.split('/').pop()
      store.threads = store.threads.filter((t) => t.threadId !== id)
      return { ok: true, data: { deleted: id } }
    }
    if (path.startsWith('/v1/admin/ask-mushi/threads?')) return { ok: true, data: { threads: store.threads } }
    return { ok: true, data: { threads: [] } }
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
  calls.length = 0
  store.threads = [
    { threadId: '11111111-1111-4111-8111-111111111111', title: 'Probe thread', lastAt: '2026-12-04T05:00:00Z', messageCount: 13, totalCostUsd: 0 },
    { threadId: '22222222-2222-4222-8222-222222222222', title: 'Why did triage stall?', lastAt: '2026-12-03T05:00:00Z', messageCount: 2, totalCostUsd: 0 },
  ]
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const buttons = () => [...document.querySelectorAll('button')]
const click = async (b: Element | undefined) => {
  if (!b) throw new Error('no button')
  await act(async () => (b as HTMLButtonElement).click())
  await act(async () => {})
}

describe('Ask Mushi history', () => {
  it('deletes a thread after the confirm step, and only that thread', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AskMushiSidebar, { open: true, onClose: () => {}, route: '/security' })))
    })
    await click(buttons().find((b) => b.textContent?.includes('History')))
    const list = () => document.querySelector('[aria-label="Recent threads"]')!.textContent!
    expect(list()).toContain('Probe thread')

    await click(buttons().find((b) => b.getAttribute('aria-label') === 'Delete thread Probe thread'))
    // Nothing is deleted before the person confirms.
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await click(buttons().find((b) => b.textContent?.trim() === 'Delete thread'))

    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([{ path: '/v1/admin/ask-mushi/threads/11111111-1111-4111-8111-111111111111', method: 'DELETE' }])
    expect(list()).not.toContain('Probe thread')
    expect(list()).toContain('Why did triage stall?')
    // Resume recent (the empty state) reloads too: the deleted thread is never offered again.
    expect(document.body.textContent).not.toContain('Probe thread')
    expect(calls.filter((c) => c.path.includes('limit=3')).length).toBeGreaterThan(1)
  })
})
