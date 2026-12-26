/**
 * FILE: apps/admin/src/lib/useIconNumber.test.ts
 * PURPOSE: The number on the installed app's icon is what Home and the app switcher count, also right
 *          after a decision, and a browser tab asks for nothing.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installApp, setOnline } from './__fixtures__/fakeCaches'

const state = vi.hoisted(() => ({ user: { id: 'u1' } as { id: string } | null, answer: null as unknown, asked: 0 }))
vi.mock('./auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('./supabase', () => ({ apiFetch: async () => (state.asked++, state.answer) }))
vi.mock('./usePageData', () => ({ usePageData: () => ({ data: null }) }))

import { wroteSomething } from './iconNumber'
import { useIconNumber } from './useIconNumber'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let icon: number[]
const Probe = () => (useIconNumber(), null)
const open = () => act(async () => root.render(createElement(Probe)))
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const counts = (c: Record<string, number>, read_only: string[] = []) => ({ ok: true, data: { counts: c, read_only } })

beforeEach(() => {
  vi.useFakeTimers()
  installApp()
  icon = []
  state.user = { id: 'u1' }
  state.asked = 0
  state.answer = counts({ a: 4, b: 1, c: 9 }, ['c'])
  Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: async (n: number) => void icon.push(n) })
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  Reflect.deleteProperty(navigator, 'setAppBadge')
  setOnline(true)
  vi.useRealTimers()
})

describe('the number on the icon', () => {
  it('is what needs you in all your apps, without the ones you can only read', async () => {
    await open()
    expect(icon).toEqual([5])
  })

  it('follows a decision once, however many requests it was', async () => {
    await open()
    state.answer = counts({ a: 3, b: 1 })
    wroteSomething()
    await pass(1_000)
    wroteSomething()
    expect(state.asked).toBe(1)
    await pass(3_000)
    expect(icon).toEqual([5, 4])
    expect(state.asked).toBe(2)
  })

  it('is read when the app is left right after a decision, and not on every look otherwise', async () => {
    await open()
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(state.asked).toBe(1)
    wroteSomething()
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(state.asked).toBe(2)
    await pass(61_000)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(state.asked).toBe(3)
  })

  it('stays when the counts cannot be read, and nothing is asked without a network', async () => {
    state.answer = { ok: false, error: { code: 'DB_ERROR', message: '' } }
    await open()
    expect(icon).toEqual([])
    setOnline(false)
    wroteSomething()
    await pass(3_000)
    expect(state.asked).toBe(1)
  })

  it('a browser tab, a browser without such a number and a signed-out app ask for nothing', async () => {
    installApp(false)
    await open()
    await act(async () => root.unmount())
    installApp()
    state.user = null
    root = createRoot(document.createElement('div'))
    await open()
    await act(async () => root.unmount())
    state.user = { id: 'u1' }
    Reflect.deleteProperty(navigator, 'setAppBadge')
    root = createRoot(document.createElement('div'))
    await open()
    expect(state.asked).toBe(0)
  })
})
