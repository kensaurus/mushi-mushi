/**
 * The update toast on the mounted provider: a person's answer always shows,
 * once; other news once a session and once a day. No React renderer for Node
 * here, so the hooks are plain stand-ins and the test runs the two effects it needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactModule from 'react'

type Toast = { message: string; reportId: string | null }
const h = vi.hoisted(() => ({
  effects: [] as Array<() => unknown>,
  toasts: [] as unknown[],
  store: new Map<string, string>(),
  foreground: [] as Array<(state: string) => void>,
  updates: { unread_total: 0, latest: [] as unknown[], server_time: 'x' },
  getUpdates: vi.fn(),
}))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof ReactModule>()
  const hooks = {
    useState: (init: unknown) => [
      typeof init === 'function' ? (init as () => unknown)() : init,
      (v: unknown) => { if (v && typeof v === 'object' && 'message' in v) h.toasts.push(v) },
    ],
    useRef: (init: unknown) => ({ current: init }),
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useEffect: (run: () => unknown) => { h.effects.push(run) },
  }
  return { ...real, default: real, ...hooks }
})
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 375, height: 812 }) },
  StyleSheet: { create: (styles: unknown) => styles },
  Platform: { OS: 'ios' },
  AppState: { addEventListener: (_: string, cb: (state: string) => void) => { h.foreground.push(cb); return { remove: () => undefined } } },
}))
vi.mock('../storage/reporter-flags', () => ({
  readReporterFlag: async (_project: string, flag: string) => h.store.get(flag) ?? null,
  writeReporterFlag: async (_project: string, flag: string, value: string) => void h.store.set(flag, value),
}))
vi.mock('../reporter-thread', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createReporterUpdateHub: () => ({ emit: h.getUpdates, subscribe: () => () => undefined, listenerCount: () => 0 }),
}))

import { MushiProvider } from '../index'

const REPLIED = 'The developer replied to your report'
const answer = { report_id: 'r1', kind: 'comment', preview: 'Which phone?', at: '2026-12-30T02:00:00+00:00' }
const fix = { report_id: 'r2', kind: 'fixed', preview: 'Fixed', at: '2026-12-30T03:00:00+00:00' }
const shown = () => h.toasts as Toast[]
const news = (...latest: unknown[]) => { h.updates = { unread_total: latest.length, latest, server_time: 'x' } }

/** Opens the app: a new session on the same phone. */
async function openApp(notifications?: object) {
  h.effects.length = h.foreground.length = 0
  ;(MushiProvider as (p: object) => unknown)({ projectId: 'p1', apiKey: 'k', children: null, notifications })
  // The toast's effect waits for the one that loads the reporter's token.
  const run = h.effects.filter((e) => /maybeShowToast|resolveReporterTokenReady/.test(String(e)))
  expect(run).toHaveLength(2)
  run.forEach((e) => e())
  await settle()
}
async function comeBack() {
  h.foreground.forEach((cb) => cb('active'))
  await settle()
}
const settle = () => new Promise((r) => setTimeout(r, 30))

describe('update toast', () => {
  beforeEach(() => {
    h.toasts.length = 0
    h.store.clear()
    h.store.set('has_reports', '1')
    h.getUpdates.mockReset().mockImplementation(async () => h.updates)
  })
  afterEach(() => vi.restoreAllMocks())

  it('shows an answer after an automatic notice the same day, and opens the answered report', async () => {
    news(fix)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(shown()).toEqual([{ message: 'A fix for your bug is ready', reportId: 'r2' }])
    news(fix, answer)
    await comeBack()
    expect(shown().slice(1)).toEqual([{ message: REPLIED, reportId: 'r1' }])
  })

  it('never shows the same answer again, not even in a new visit a day later', async () => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    await comeBack()
    h.store.set('toast_shown_at', '1')
    await openApp()
    expect(shown()).toHaveLength(1)
  })

  it('never shows it again when the phone can not save the mark', async () => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    h.store.delete('toast_answer_at')
    await comeBack()
    expect(shown()).toHaveLength(1)
  })

  it('a second fix the same day still shows nothing', async () => {
    news(fix)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    news({ ...fix, report_id: 'r3', at: '2026-12-30T04:00:00+00:00' })
    await comeBack()
    await openApp()
    expect(shown()).toHaveLength(1)
  })

  it('notifications.toast: false shows nothing and asks for nothing', async () => {
    news(answer)
    await openApp({ toast: false })
    await comeBack()
    expect(shown()).toEqual([])
    expect(h.getUpdates).not.toHaveBeenCalled()
  })
})
