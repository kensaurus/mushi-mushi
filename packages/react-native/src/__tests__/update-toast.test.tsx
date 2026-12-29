/**
 * The update toast on the mounted provider: a person's answer always shows,
 * until it is opened or closed; other news once a session and once a day. No
 * React renderer for Node here, so the hooks are plain stand-ins (state and refs
 * live until the next openApp) and the test runs the effects it needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactModule from 'react'

type Toast = { message: string; latest: Array<{ report_id: string }>; answerAt?: string }
const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  effects: [] as Array<() => unknown>,
  toasts: [] as unknown[],
  store: new Map<string, string>(),
  foreground: [] as Array<(state: string) => void>,
  updates: { unread_total: 0, latest: [] as unknown[], server_time: 'x' },
  getUpdates: vi.fn(),
  phone: undefined as string | undefined,
  enqueue: vi.fn(async (_report: { screenshotDataUrl?: string }) => true),
  flush: vi.fn(async () => 0),
  onSynced: undefined as ((reportId: string) => void) | undefined,
}))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof ReactModule>()
  const slot = <T,>(make: () => T) => (h.slots[h.at++] ??= make()) as T
  const hooks = {
    useState: (init: unknown) => {
      const s = slot(() => ({ v: typeof init === 'function' ? (init as () => unknown)() : init }))
      return [s.v, (next: unknown) => {
        s.v = typeof next === 'function' ? (next as (prev: unknown) => unknown)(s.v) : next
        if (next && typeof next === 'object' && 'message' in next) h.toasts.push(s.v)
      }]
    },
    useRef: (init: unknown) => slot(() => ({ current: init })),
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useEffect: (run: () => unknown) => { h.effects.push(run) },
  }
  return { ...real, default: real, ...hooks }
})
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 375, height: 812 }) },
  StyleSheet: { create: (styles: unknown) => styles },
  View: 'View',
  Text: 'Text',
  TouchableOpacity: 'TouchableOpacity',
  useColorScheme: () => 'light',
  Platform: { OS: 'ios' },
  Settings: { get: (key: string) => (key === 'AppleLanguages' && h.phone ? [h.phone] : undefined) },
  AppState: { addEventListener: (_: string, cb: (state: string) => void) => { h.foreground.push(cb); return { remove: () => undefined } } },
}))
vi.mock('../capture/device-info', () => ({ getDeviceInfo: () => ({ platform: 'ios' }) }))
vi.mock('../storage/reporter-flags', () => ({
  readReporterFlag: async (_project: string, flag: string) => h.store.get(flag) ?? null,
  writeReporterFlag: async (_project: string, flag: string, value: string) => void h.store.set(flag, value),
}))
vi.mock('../storage/async-storage-queue', () => ({
  AsyncStorageQueue: class {
    enqueue = h.enqueue
    flush = h.flush
    constructor(config: { onSynced: (reportId: string) => void }) { h.onSynced = config.onSynced }
  },
}))
vi.mock('../reporter-thread', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createReporterUpdateHub: () => ({ emit: h.getUpdates, subscribe: () => () => undefined, listenerCount: () => 0 }),
}))

import { MUSHI_GEOMETRY } from '@mushi-mushi/core'
import { reporterCopy, reporterToastReportId } from '@mushi-mushi/core/reporter-ui'
import { getLocale } from '@mushi-mushi/web/i18n'
import { MushiUpdateToast } from '../components/MushiUpdateToast'
import { MushiBottomSheet, MushiFloatingButton, MushiProvider } from '../index'

const REPLIED = 'The developer replied to your report'
const answer = { report_id: 'r1', kind: 'comment', preview: 'Which phone?', at: '2026-12-30T02:00:00+00:00' }
const fix = { report_id: 'r2', kind: 'fixed', preview: 'Fixed', at: '2026-12-30T03:00:00+00:00' }
/** Every toast so far, with the report its View opens. */
const shown = () => (h.toasts as Toast[]).map(({ latest, ...toast }) => ({ ...toast, reportId: reporterToastReportId({ latest }) }))
/** The props the provider gives one of its components. */
function propsOf(node: unknown, type: unknown): Record<string, unknown> {
  const { children } = (node as { props: { children: unknown[] } }).props
  return (children as Array<{ type?: unknown; props: Record<string, unknown> } | null>).find((el) => el?.type === type)!.props
}
const news = (...latest: unknown[]) => { h.updates = { unread_total: latest.length, latest, server_time: 'x' } }

let screen: unknown
let appProps: object
function render() {
  h.at = 0
  screen = (MushiProvider as (p: object) => unknown)(appProps)
}
/** The toast on the screen now, or null: its two buttons, and the timer it starts. */
function toastNow() {
  render()
  const { children } = (screen as { props: { children: Array<{ type?: unknown; props: object } | null> } }).props
  const el = children.find((c) => c?.type === MushiUpdateToast)
  if (!el) return null
  h.effects.length = 0
  const box = (MushiUpdateToast as (p: object) => unknown)(el.props) as { props: { style: object[]; children: Array<{ props: { onPress?: () => void } }> } }
  const [startTimer] = h.effects
  const [view, close] = box.props.children.flatMap((c) => c.props.onPress ?? [])
  const { bottom } = Object.assign({}, ...box.props.style) as { bottom: number }
  return { startTimer, view, close, bottom }
}
/** Opens the app: a new session on the same phone, whether the last one was closed or killed. */
async function openApp(notifications?: object, widget?: object) {
  h.effects.length = h.foreground.length = h.slots.length = 0
  appProps = { projectId: 'p1', apiKey: 'k', children: null, notifications, widget }
  render()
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
    vi.stubGlobal('fetch', async () => Response.json({ ok: true, data: {} }))
    h.toasts.length = 0
    h.store.clear()
    h.store.set('has_reports', '1')
    h.getUpdates.mockReset().mockImplementation(async () => h.updates)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    h.phone = undefined
  })

  it('shows an answer after an automatic notice the same day, and opens the answered report', async () => {
    news(fix)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(shown()).toEqual([{ message: 'A fix for your bug is ready', reportId: 'r2' }])
    news(fix, answer)
    await comeBack()
    expect(shown().slice(1)).toEqual([{ message: REPLIED, reportId: 'r1', answerAt: answer.at }])
  })

  it('shows an answer again at the next start when the app was killed before anyone opened or closed it', async () => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    await comeBack()
    expect(shown(), 'not twice in the same run').toHaveLength(1)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(2))
    expect(toastNow()).not.toBeNull()
  })

  it.each(['close', 'view'] as const)('never shows an answer again after %s, not even in a new visit a day later', async (button) => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    toastNow()![button]()
    expect(toastNow()).toBeNull()
    expect(propsOf(screen, MushiBottomSheet).visible).toBe(button === 'view')
    await comeBack()
    h.store.set('toast_shown_at', '1')
    await openApp()
    expect(shown()).toHaveLength(1)
  })

  it.each([
    ['one report, answered twice: that report', [answer, { ...answer, at: '2026-12-30T02:05:00+00:00' }], 'r1'],
    ['two reports: the list', [answer, { ...answer, report_id: 'r7' }], null],
  ])('View with answers on %s', async (_, latest, openReportId) => {
    news(...latest)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    toastNow()!.view()
    render()
    expect(propsOf(screen, MushiBottomSheet)).toMatchObject({ visible: true, preferredTab: 'inbox', openReportId })
    // The host's own button opens the reports as before.
    ;(screen as { props: { value: { openMyReports(): void } } }).props.value.openMyReports()
    render()
    expect(propsOf(screen, MushiBottomSheet).openReportId).toBeUndefined()
  })

  it('an answer waits for a tap, other news closes itself after 8 s and is not an answer seen', async () => {
    const after8s = () => {
      vi.useFakeTimers()
      toastNow()!.startTimer()
      vi.advanceTimersByTime(8000)
      vi.useRealTimers()
      return toastNow()
    }
    news(fix)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(after8s()).toBeNull()
    expect(h.store.get('toast_answer_at')).toBeUndefined()

    news(answer)
    await comeBack()
    expect(after8s()).not.toBeNull()
  })

  it('goes away when the answered report is read another way in the app', async () => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    const { value } = (screen as { props: { value: { markReportRead(id: string): Promise<number> } } }).props
    await value.markReportRead('r9')
    expect(toastNow()).not.toBeNull()
    await value.markReportRead('r1')
    expect(toastNow()).toBeNull()
  })

  it('answers on two reports: stays while one is unread, View then opens that one, and goes when both are read', async () => {
    news(answer, { ...answer, report_id: 'r7' })
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    const read = (id: string) => (screen as { props: { value: { markReportRead(id: string): Promise<number> } } }).props.value.markReportRead(id)
    await read('r1')
    expect(toastNow()).not.toBeNull()
    await read('r7')
    expect(toastNow()).toBeNull()

    await openApp()
    await read('r1')
    toastNow()!.view()
    render()
    expect(propsOf(screen, MushiBottomSheet).openReportId).toBe('r7')
  })

  // An answer stays until it is tapped, so it must leave the app's tab bar free.
  it.each([
    ['the inset of the app', { trigger: 'manual', inset: { bottom: 120 } }, 120],
    ['an inset of 0', { trigger: 'manual', inset: { bottom: 0 } }, 0],
    ['no inset', { trigger: 'manual' }, 96],
  ])('sits above the bottom edge by %s', async (_, widget, bottom) => {
    news(answer)
    await openApp(undefined, widget)
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(toastNow()!.bottom).toBe(bottom)
  })

  it.each([[undefined], [{ bottom: 0 }], [{ bottom: 120 }]])('leaves the floating button free, inset %o', async (inset) => {
    news(answer)
    await openApp(undefined, { inset })
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    const button = propsOf(screen, MushiFloatingButton).inset as { bottom: number } | undefined
    // Without an inset the button is at most 50 from the edge (iOS).
    expect(toastNow()!.bottom).toBeGreaterThanOrEqual((button?.bottom ?? 50) + MUSHI_GEOMETRY.fabSize)
    expect(toastNow()!.bottom).toBeGreaterThanOrEqual(inset ? 0 : 96)
  })

  it('never shows it twice in one run when the phone can not save the mark', async () => {
    news(answer)
    await openApp()
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    toastNow()!.close()
    h.store.delete('toast_answer_at')
    await comeBack()
    expect(shown()).toHaveLength(1)
  })

  it.each([
    ['th', 'ja-JP', 'th'],
    [undefined, 'ja-JP', 'ja'],
    ['en', 'th-TH', 'en'],
    [undefined, 'fi-FI', 'en'],
  ])('speaks the language of the form: app %s, phone %s', async (app, phone, expected) => {
    h.phone = phone
    news(answer)
    await openApp(undefined, { locale: app })
    await vi.waitFor(() => expect(shown()).toHaveLength(1))
    expect(shown()[0].message).toBe(reporterCopy(expected).ui.toastReplied)
    const [button, sheet] = [MushiFloatingButton, MushiBottomSheet].map((type) => propsOf(screen, type))
    expect([button.locale, sheet.locale]).toEqual([expected, expected])
    expect(sheet.screenshotSensitiveHint).toBe(getLocale(expected).step3.screenshotSensitiveHint)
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

// "Kept on this phone" must be true: such a report goes out by itself later.
describe('a report that did not go through', () => {
  beforeEach(() => h.enqueue.mockClear())
  afterEach(() => vi.unstubAllGlobals())
  const REPORT = { description: 'The pay button does nothing', category: 'bug' }
  /** Opens the app with a server that answers a report like this. */
  async function app(answerTo: (body: { description: string; screenshotDataUrl?: string }) => Promise<Response>) {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (String(url).endsWith('/v1/reports')
      ? answerTo(JSON.parse(String(init!.body)))
      : Response.json({ ok: true, data: {} })))
    await openApp()
    return (screen as { props: { value: { submitReport(r: object): Promise<object> } } }).props.value
  }
  async function submit(status: number, code: string, screenshotDataUrl?: string) {
    const value = await app(async () => Response.json({ ok: false, error: { code, message: 'x' } }, { status, headers: { 'Retry-After': '600' } }))
    return value.submitReport({ ...REPORT, screenshotDataUrl })
  }

  it.each([
    [400, 'INGEST_ERROR'],
    [403, 'INSUFFICIENT_SCOPE'],
    [413, 'HTTP_413'],
    [422, 'VALIDATION_ERROR'],
  ])('%i %s: the server never takes it, so it is not kept', async (status, code) => {
    expect(await submit(status, code)).toEqual({ ok: false, failureKind: 'permanent' })
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  const PICTURE = 'data:image/png;base64,'
  const LARGE = PICTURE + 'A'.repeat(4 * 1024 * 1024)
  it('its picture is too large to send: it goes without the picture, and says so', async () => {
    const bodies: Array<{ description: string; screenshotDataUrl?: string }> = []
    const value = await app(async (body) => { bodies.push(body); return Response.json({ ok: true, data: { reportId: 'x' } }) })
    expect(await value.submitReport({ ...REPORT, screenshotDataUrl: LARGE })).toEqual({ ok: true, screenshotDropped: true })
    expect(bodies.map((b) => [b.description, b.screenshotDataUrl])).toEqual([[REPORT.description, undefined]])
  })

  it('the server says it is too large (413): the same', async () => {
    const pictures: boolean[] = []
    const value = await app(async (body) => {
      pictures.push(!!body.screenshotDataUrl)
      return body.screenshotDataUrl ? Response.json({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE' } }, { status: 413 }) : Response.json({ ok: true, data: {} })
    })
    expect(await value.submitReport({ ...REPORT, screenshotDataUrl: PICTURE })).toEqual({ ok: true, screenshotDropped: true })
    expect(pictures).toEqual([true, false])
  })

  it('too large, and no connection for the rest: kept without the picture', async () => {
    expect(await submit(503, 'HTTP_503', LARGE)).toEqual({ ok: false, queued: true, failureKind: 'retrying' })
    expect(h.enqueue.mock.calls[0]![0].screenshotDataUrl).toBeUndefined()
  })

  // A company network or a firewall in between: its page, not our API's answer (ADR 0155).
  it('403 from something on the way: kept', async () => {
    const value = await app(async () => new Response('<html></html>', { status: 403, headers: { 'Content-Type': 'text/html' } }))
    expect(await value.submitReport(REPORT)).toEqual({ ok: false, queued: true, failureKind: 'retrying' })
    expect(h.enqueue).toHaveBeenCalledTimes(1)
  })

  it('goes out when the app comes back to the front', async () => {
    await app(async () => Response.json({ ok: true, data: {} }))
    h.flush.mockClear()
    h.foreground.forEach((cb) => cb('background'))
    expect(h.flush).not.toHaveBeenCalled()
    await comeBack()
    expect(h.flush).toHaveBeenCalledTimes(1)
  })

  it("the phone's first report, kept and sent later: its answer is announced", async () => {
    h.store.clear()
    h.toasts.length = 0
    h.getUpdates.mockReset().mockImplementation(async () => h.updates)
    news(answer)
    await app(async () => Response.json({ ok: true, data: {} }))
    expect(shown(), 'no report yet').toEqual([])
    h.onSynced!('r1')
    await comeBack()
    expect(shown().map((t) => t.reportId)).toEqual(['r1'])
  })

  it('429: kept, and says it was too fast', async () => {
    expect(await submit(429, 'RATE_LIMITED')).toEqual({ ok: false, queued: true, failureKind: 'rate_limited' })
  })

  it('503: kept', async () => {
    expect(await submit(503, 'HTTP_503')).toEqual({ ok: false, queued: true, failureKind: 'retrying' })
  })
})
