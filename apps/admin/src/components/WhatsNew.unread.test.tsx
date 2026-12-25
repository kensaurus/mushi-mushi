/**
 * @vitest-environment jsdom
 *
 * A new account read "What's new · 206 unread" (2026-12-23, live console): every entry since the
 * first release. What came out before the account was made is not news to it.
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWhatsNew } from './WhatsNew'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const entries = ['2026-12-08', '2026-12-07', '2026-12-06', '2026-11-01'].map((date) => ({ date }))

async function unread(accountSince?: string) {
  const got: { now?: ReturnType<typeof useWhatsNew> } = {}
  function Probe() {
    got.now = useWhatsNew(accountSince)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Probe)))
  const { hasUnread, unreadCount, openPanel } = got.now!
  return { hasUnread, unreadCount, read: () => act(() => openPanel()), now: () => got.now!.unreadCount }
}

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ entries }) }))
})
afterEach(() => vi.unstubAllGlobals())

it('counts from the day the account was made until something was read', async () => {
  expect(await unread('2026-12-06T10:00:00Z')).toMatchObject({ hasUnread: true, unreadCount: 2 })
  expect(await unread('2026-12-20T10:00:00Z')).toMatchObject({ hasUnread: false, unreadCount: 0 })
  expect(await unread()).toMatchObject({ unreadCount: 4 })
  const opened = await unread('2026-12-06T10:00:00Z')
  opened.read()
  expect(opened.now()).toBe(0)
})
