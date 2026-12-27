/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/ReleasesPage.newDraft.test.tsx
 * PURPOSE: A draft that was just made opens where it lives, under Drafts, and a `?tab=batch`
 *          link opens the "Next to ship" tab.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ made: { release: { id: '2000000f-0000-4000-8000-000000000001' } } as object, posted: [] as string[] }))
vi.mock('../lib/useEntitlements', () => ({
  isByokLocked: () => false,
  useServerUpdateWords: () => '',
  useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null, has: () => true }),
}))
vi.mock('../components/ProjectSwitcher', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveProjectId: () => 'p1' }))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, errorCode: null, reload: () => {}, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/supabase', async (orig) => {
  const answer = async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST') {
      mocks.posted.push(path)
      return { ok: true, data: mocks.made }
    }
    return { ok: true, data: {} }
  }
  return { ...(await orig<Record<string, unknown>>()), apiFetch: answer, apiFetchMutate: answer }
})
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, children }: { title: string; strip?: never; children?: never }) => createElement('div', null, title, strip, children) }))

import { ReleasesPage } from './ReleasesPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
let search = ''
function Address() {
  search = useLocation().search
  return null
}
const open = (at: string) =>
  act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(ToastProvider, null, createElement(ReleasesPage), createElement(Address)))))

beforeEach(() => {
  mocks.posted = []
  mocks.made = { release: { id: '2000000f-0000-4000-8000-000000000001' } }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const draftOne = async (at: string) => {
  await open(at)
  const version = host.querySelector<HTMLInputElement>('input[placeholder="1.2.3"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(version, '1.4.0')
    version.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Generate draft with AI'))!.click())
  expect(mocks.posted).toHaveLength(1)
  return new URLSearchParams(search)
}

it('opens the Drafts tab with the new draft in view', async () => {
  const at = await draftOne('/releases?tab=draft')
  expect(at.get('tab')).toBe('drafts')
  expect(at.get('release')).toBe('2000000f-0000-4000-8000-000000000001')
})

it('an answer without an id opens the list, never an older release', async () => {
  mocks.made = {}
  const at = await draftOne('/releases?tab=draft&release=3000000f-0000-4000-8000-000000000001')
  expect(at.get('tab')).toBe('drafts')
  expect(at.get('release')).toBeNull()
})

it('a link to the Batch tab opens it', async () => {
  await open('/releases?tab=batch')
  const tab = [...host.querySelectorAll('[aria-selected="true"], [aria-current], [aria-pressed="true"]')].map((t) => t.textContent).join(' ')
  expect(tab).toContain('Next to ship')
})
