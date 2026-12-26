/**
 * @vitest-environment jsdom
 *
 * The offer line on Home: to a device that gets no notices yet, to one that signed up before notices followed
 * the bug, and as the Home Screen step on an iPhone. Closed once it stays closed, and a server without keys
 * offers nothing.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  support: { supported: true } as { supported: boolean; reason?: string },
  device: false,
  keys: true,
  settings: null as Record<string, unknown> | null,
  subscribe: { ok: true } as { ok: boolean; message?: string },
  puts: [] as unknown[],
}))
vi.mock('../../lib/pwa', () => ({
  detectPushSupportInBrowser: () => s.support,
  getWorkingPushSubscription: async () => (s.device ? {} : null),
  serverSendsNotices: async () => s.keys,
  subscribeToPush: async () => {
    if (s.subscribe.ok) s.device = true
    return s.subscribe
  },
}))
vi.mock('../../lib/supabase', () => ({
  apiFetch: async () => ({ ok: true, data: { settings: s.settings } }),
  apiFetchMutate: async (_path: string, init: { body: string }) => {
    s.puts.push(JSON.parse(init.body))
    s.settings = { time_zone: 'Asia/Tokyo' }
    return { ok: true, data: { settings: s.settings } }
  },
}))
const success = vi.hoisted(() => vi.fn())
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success, error: vi.fn() }) }))

import { NoticeOffer } from './NoticeOffer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(s, { support: { supported: true }, device: false, keys: true, settings: null, subscribe: { ok: true }, puts: [] })
  vi.stubGlobal('Notification', { permission: 'default' })
  localStorage.clear()
  success.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const show = (newDevice = true) => act(async () => root.render(createElement(MemoryRouter, null, createElement(NoticeOffer, { userId: 'me', newDevice }))))
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(words))

describe('NoticeOffer', () => {
  it('one tap signs the device up and makes the settings; then the line is gone', async () => {
    await show()
    expect(host.textContent).toContain('Get a notice when a fix is ready')
    await act(async () => button('Turn on')!.click())
    expect(s.puts).toHaveLength(1)
    expect(host.textContent).toBe('')
    expect(success).toHaveBeenCalledTimes(1)
  })

  it('a device that signed up earlier and has no settings is offered them anywhere; one with settings is not', async () => {
    s.device = true
    await show(false)
    expect(host.textContent).toContain('signed up, but not for bugs yet')
    await act(async () => button('Turn on')!.click())
    expect(s.puts).toEqual([{ time_zone: Intl.DateTimeFormat('en-GB').resolvedOptions().timeZone }])
    act(() => root.unmount())
    root = createRoot(host)
    await show(false)
    expect(host.textContent).toBe('')
  })

  it('says why it did not work, and stays', async () => {
    s.subscribe = { ok: false, message: 'Notifications are blocked for this site.' }
    await show()
    await act(async () => button('Turn on')!.click())
    expect(host.textContent).toContain('Notifications are blocked for this site.')
    expect(s.puts).toEqual([])
  })

  it('an iPhone in the browser hears about the Home Screen first', async () => {
    s.support = { supported: false, reason: 'ios_not_standalone' }
    await show()
    expect(host.textContent).toContain('Add to Home Screen')
    expect(button('Turn on')).toBeUndefined()
  })

  it('closed once, it stays closed', async () => {
    await show()
    await act(async () => button('Not now')!.click())
    act(() => root.unmount())
    root = createRoot(host)
    await show()
    expect(host.textContent).toBe('')
  })

  it.each([
    ['this server sends none', () => (s.keys = false)],
    ['the browser blocks them', () => vi.stubGlobal('Notification', { permission: 'denied' })],
    ['the browser cannot', () => (s.support = { supported: false, reason: 'no_push' })],
  ])('nothing is offered when %s', async (_why, set) => {
    set()
    await show()
    expect(host.textContent).toBe('')
  })
})
