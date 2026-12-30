/** @vitest-environment jsdom */
/**
 * FILE: apps/admin/src/components/notifications/SentUpdates.test.tsx
 * PURPOSE: The updates sent to reporters: on a wide window the list and the update being read stand side by
 *          side; on a narrow one each row keeps its own link and its buttons.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ wide: true }))
vi.mock('../../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), h.wide] }
})

import { SentUpdates } from './SentUpdates'
import type { ReporterNotification } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const update = (id: string, over: Partial<ReporterNotification> = {}): ReporterNotification => ({
  id, project_id: 'p1', report_id: `bug-${id}`, reporter_token_hash: 'rk1_aaaabbbbcccc', notification_type: 'fixed',
  message: `Message ${id}`, payload: { note: `payload ${id}` }, read_at: null, created_at: '2026-12-20T10:00:00Z', ...over,
})

let root: Root
let host: HTMLDivElement
const onMarkRead = vi.fn(async (_id: string) => true)

async function open(updates: ReporterNotification[], over: Partial<Parameters<typeof SentUpdates>[0]> = {}) {
  const element = createElement(SentUpdates, {
    projectId: 'p1', updates, loading: false, error: null, onRetry: () => undefined, show: 'all', type: '', onFilter: () => undefined,
    unread: 1, bulking: false, onMarkRead, onMarkAllRead: () => undefined, status: null, empty: createElement('p', null, 'Nothing sent yet'), ...over,
  })
  const router = createMemoryRouter([{ path: '/', element }])
  await act(async () => root.render(createElement(RouterProvider, { router })))
}
const press = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => (el as HTMLElement).click()) }
const button = (scope: ParentNode, name: string) => [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(name))
const pane = () => host.querySelector('[data-testid="notifications-sent-pane"]')

beforeEach(() => {
  h.wide = true
  onMarkRead.mockClear()
  Element.prototype.scrollIntoView = () => undefined
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

it('reads the first update beside the list, with its bug and what the widget received', async () => {
  await open([update('a'), update('b')])
  expect(pane()?.getAttribute('data-update')).toBe('a')
  expect(pane()?.querySelector('a[href="/reports/bug-a"]')).not.toBeNull()
  expect(pane()?.textContent).toContain('payload a')
  await press(host.querySelector('[data-pane-row="b"] a'))
  expect(pane()?.getAttribute('data-update')).toBe('b')
})

it('marks the update in the pane as read, and offers it only while it is not opened', async () => {
  await open([update('a'), update('b', { read_at: '2026-12-20T12:00:00Z' })])
  await press(button(pane()!, 'Mark read'))
  expect(onMarkRead).toHaveBeenCalledWith('a')
  await press(host.querySelector('[data-pane-row="b"] a'))
  expect(button(pane()!, 'Mark read')).toBeUndefined()
})

it('shows the words the reporter read, not only inside the payload', async () => {
  await open([update('a', { message: null, notification_type: 'fixed', payload: { message: 'Does it work for you now?' } })])
  expect(pane()?.querySelector('[data-testid="update-said"]')?.textContent).toBe('Does it work for you now?')
})

it('keeps the bug, the payload and Mark read in the row on a narrow window', async () => {
  h.wide = false
  await open([update('a')])
  const row = host.querySelector('[data-testid="notifications-sent-row"]')!
  expect(row.querySelector('a')?.getAttribute('href')).toBe('/reports/bug-a')
  expect(row.textContent).not.toContain('payload a')
  await press(button(row, 'Show payload'))
  expect(row.textContent).toContain('payload a')
  await press(button(row, 'Mark read'))
  expect(onMarkRead).toHaveBeenCalledWith('a')
})

it('says why the list is empty, and shows a failed read as a failure', async () => {
  await open([])
  expect(host.textContent).toContain('Nothing sent yet')
  await open([], { updates: null, error: 'boom' })
  expect(host.textContent).not.toContain('Nothing sent yet')
  expect(button(host, 'Try again') ?? button(host, 'Retry')).toBeTruthy()
})
