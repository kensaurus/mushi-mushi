/**
 * @vitest-environment jsdom
 *
 * Notices on your devices (ADR 0159): the first device's time zone makes the settings, each change is saved
 * at once, a change that was not saved goes back, and a zone the server doesn't know is asked for.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const DEFAULTS = { serious: true, ready: true, stuck: true, critical_at_night: false, quiet_from: 22, quiet_to: 8 }
const server = vi.hoisted(() => ({ saved: null as Record<string, unknown> | null, device: true, puts: [] as unknown[], refuse: null as { code: string; message: string } | null }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: { settings: server.saved } })),
  apiFetchMutate: vi.fn(async (_path: string, init: { body: string }) => {
    const change = JSON.parse(init.body) as Record<string, unknown>
    server.puts.push(change)
    if (server.refuse) return { ok: false, error: server.refuse }
    server.saved = { ...DEFAULTS, ...server.saved, ...change }
    return { ok: true, data: { settings: server.saved } }
  }),
}))
const devices = vi.hoisted(() => ({ all: null as string[] | null, stop: vi.fn() }))
vi.mock('../../lib/pwa', () => ({
  PUSH_SENDS: 'What is sent.',
  getWorkingPushSubscription: async () => (server.device ? {} : null),
  getCurrentPushSubscription: async () => ({ endpoint: 'this' }),
  readNoticeDevices: async () => devices.all,
  stopNoticesEverywhere: devices.stop,
}))
vi.mock('../voice/PushNotifyCard', () => ({ PushNotifyCard: () => null }))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: toastError }) }))

import { NoticeSettings } from './NoticeSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(server, { saved: null, device: true, puts: [], refuse: null })
  toastError.mockClear()
  Object.assign(devices, { all: null })
  devices.stop.mockReset().mockImplementation(async () => {
    devices.all = []
    return { ok: true }
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = () => act(async () => root.render(createElement(NoticeSettings)))
const control = <T extends HTMLElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)
const pick = (label: string, value: string) =>
  act(async () => {
    const el = control<HTMLSelectElement>(label)!
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })

describe('NoticeSettings', () => {
  it("makes the settings with this device's time zone, and saves each change at once", async () => {
    await show()
    expect(server.puts).toEqual([{ time_zone: Intl.DateTimeFormat('en-GB').resolvedOptions().timeZone }])
    await act(async () => control('A fix is ready')!.click())
    await pick('Quiet from', '23')
    expect(server.puts.slice(1)).toEqual([{ ready: false }, { quiet_from: 23 }])
    expect(control('A fix is ready')!.getAttribute('aria-checked')).toBe('false')
  })

  it('without a device there is nothing to choose, and nothing is made', async () => {
    server.device = false
    await show()
    expect(server.puts).toEqual([])
    expect(control('A fix is ready')).toBeNull()
  })

  it('critical bugs at night is only asked while there are quiet hours', async () => {
    server.saved = { ...DEFAULTS, time_zone: 'Asia/Tokyo' }
    await show()
    expect(control('Critical bugs in quiet hours')!.getAttribute('aria-checked')).toBe('false')
    await pick('Quiet from', '8')
    expect(control('Critical bugs in quiet hours')).toBeNull()
    expect(host.textContent).toContain('Off: both hours are the same.')
  })

  it('a change that was not saved goes back and says so', async () => {
    server.saved = { ...DEFAULTS, time_zone: 'Asia/Tokyo' }
    await show()
    server.refuse = { code: 'DB_ERROR', message: 'Your notice settings could not be saved' }
    await act(async () => control('A serious bug')!.click())
    expect(control('A serious bug')!.getAttribute('aria-checked')).toBe('true')
    expect(toastError).toHaveBeenCalledWith('Not saved', 'Your notice settings could not be saved')
  })

  it('stops them on all devices after a question that names how many, and only where another device gets them', async () => {
    const button = (label: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.includes(label))
    for (const all of [null, [], ['this']]) {
      devices.all = all
      await act(async () => root.render(createElement(NoticeSettings, { key: String(all?.length) })))
      expect(button('Stop on all devices'), String(all)).toHaveLength(0)
    }
    devices.all = ['this', 'lost', 'old']
    await act(async () => root.render(createElement(NoticeSettings, { key: 'three' })))
    await act(async () => button('Stop on all devices')[0].click())
    expect(document.body.textContent).toContain('Stop notices on all 3 devices?')
    expect(document.body.textContent).toContain('a phone you lost')
    expect(devices.stop).not.toHaveBeenCalled()
    await act(async () => button('Stop on all devices').at(-1)!.click())
    expect(devices.stop).toHaveBeenCalledOnce()
    expect(button('Stop on all devices')).toHaveLength(0)
  })

  it('says so when they were not stopped', async () => {
    devices.all = ['lost']
    devices.stop.mockResolvedValue({ ok: false, message: 'Try again.' })
    await show()
    const button = () => [...document.querySelectorAll('button')].filter((b) => b.textContent?.includes('Stop on all devices'))
    await act(async () => button()[0].click())
    expect(document.body.textContent).toContain('Stop notices on your device?')
    await act(async () => button().at(-1)!.click())
    expect(toastError).toHaveBeenCalledWith('Not stopped', 'Try again.')
    expect(button()).toHaveLength(1)
  })

  it("asks for a time zone when the server doesn't know this device's", async () => {
    server.refuse = { code: 'UNKNOWN_TIME_ZONE', message: "This server doesn't know the time zone." }
    await show()
    expect(host.textContent).toContain("This server doesn't know the time zone.")
    server.refuse = null
    await pick('Your time zone', 'Asia/Tokyo')
    expect(server.saved).toMatchObject({ time_zone: 'Asia/Tokyo' })
    expect(control('A fix is ready')).not.toBeNull()
  })
})
