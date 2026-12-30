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
  /** The person's list, and how often it was asked for. */
  reports: vi.fn(),
  /** The requests for updates, and for "read". */
  getUpdates: vi.fn(),
  phone: undefined as string | undefined,
  enqueue: vi.fn(async (_report: { screenshotDataUrl?: string }) => true),
  flush: vi.fn(async () => 0),
  read: vi.fn(),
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
vi.mock('../storage/secure-storage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadReporterToken: async () => h.store.get('token') ?? null,
  saveReporterToken: async (token: string) => void h.store.set('token', token),
}))
vi.mock('../storage/async-storage-queue', () => ({
  AsyncStorageQueue: class {
    enqueue = h.enqueue
    flush = h.flush
    constructor(config: { onSynced: (reportId: string) => void }) { h.onSynced = config.onSynced }
  },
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
/** Signatures being worked out now: the only step here that runs outside the event loop, so a busy machine can take any time over one. */
let signing = 0
for (const step of ['digest', 'importKey', 'sign'] as const) {
  const real = (crypto.subtle[step] as (...args: unknown[]) => Promise<unknown>).bind(crypto.subtle)
  Object.defineProperty(crypto.subtle, step, { configurable: true, value: (...args: unknown[]) => { signing++; return real(...args).finally(() => { signing-- }) } })
}
/** Until everything has been done that does not wait for the test: 50 turns of the event loop in a row with nothing being signed. No clock: a fixed 50 ms was too short on a busy machine (2026-12-30). */
async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 50; quiet = signing > 0 ? 0 : quiet + 1) await new Promise<void>((r) => { setImmediate(() => r()) })
}
/** A test that fails under a fake clock must not leave it on: every later wait would last until its 30 s limit, half an hour in all. */
afterEach(() => void vi.useRealTimers())
/** The server: the updates, the answer to "read", and nothing else to say. */
async function server(url: string): Promise<Response> {
  const path = new URL(String(url)).pathname
  const data = path.endsWith('/reporter/updates') ? await h.getUpdates() : path.endsWith('/reporter/reports') ? await h.reports() : path.endsWith('/read') ? h.read(path) : {}
  return data ? Response.json({ ok: true, data }) : Response.json({ ok: false, error: { code: 'NO' } }, { status: 400 })
}
type Mushi = {
  setUser: (user: { id: string }) => void
  identify(id: string): void
  identifyWithToken(token: string | null): void
  reset(): void
  markReportRead(id: string): Promise<number>
  onReporterUpdate(cb: (u: { unread_total: number; latest: unknown[] }) => void): () => void
}
const sdk = () => (screen as { props: { value: Mushi } }).props.value
const tokenFor = (sub: string) => `x.${btoa(JSON.stringify({ projectId: 'p1', sub }))}.x`

describe('update toast', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', server)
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
      const toast = toastNow()!
      vi.useFakeTimers()
      toast.startTimer()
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

describe('the reports of the person here', () => {
  const byId = (id: string) => sdk().identify(id)
  const byToken = (id: string) => sdk().identifyWithToken(tokenFor(id))
  const bySetUser = (id: string) => sdk().setUser({ id })
  /** An earlier start of the app, where this person signed in and sent a report. */
  async function earlierStart(id: string) {
    await openApp()
    byId(id)
    await settle()
    h.store.set('has_reports', '1')
    h.getUpdates.mockClear()
    h.toasts.length = 0
  }
  /** An answer from the server that comes when the test says so. */
  function slowly() {
    let answerNow = () => {}
    const updates = h.updates
    h.getUpdates.mockImplementationOnce(() => new Promise((r) => { answerNow = () => r(updates) }))
    return async () => { answerNow(); await settle() }
  }
  const totals = (cb: { mock: { calls: Array<Array<{ unread_total: number }>> } }) => cb.mock.calls.map(([u]) => u!.unread_total)

  beforeEach(() => {
    vi.stubGlobal('fetch', server)
    h.toasts.length = 0
    h.store.clear()
    h.getUpdates.mockReset().mockImplementation(async () => h.updates)
    h.read.mockReset().mockReturnValue({ marked_read: 1, unread_total: 0 })
    news(answer)
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([['identify()', byId], ['identifyWithToken()', byToken], ['setUser()', bySetUser]])('signed in by %s a moment after the start: the answer shows without leaving the app', async (_, signIn) => {
    await earlierStart('person-a')
    await openApp()
    expect(shown(), 'nobody is named yet').toEqual([])
    signIn('person-a')
    await settle()
    expect(shown().map((t) => t.reportId)).toEqual(['r1'])
    expect(h.getUpdates).toHaveBeenCalledTimes(1)
  })

  describe('this phone does not know of their reports yet', () => {
    const DAY = 24 * 60 * 60 * 1000
    beforeEach(() => void h.reports.mockReset().mockReturnValue({ reports: [{ id: 'r1' }] }))
    const asked = () => [h.reports.mock.calls.length, h.getUpdates.mock.calls.length]

    it.each([
      ['a sign-out', async () => { byToken('person-a'); await settle(); sdk().reset(); await settle(); h.reports.mockClear(); h.getUpdates.mockClear(); await openApp(); h.toasts.length = 0 }],
      ['another phone', async () => {}],
      ['their name only, at first', async () => { byId('person-a'); await settle() }],
    ])('signed in with a token after %s: asked for once, and the answer shows', async (_, before) => {
      await openApp()
      await before()
      expect(asked()).toEqual([0, 0])
      byToken('person-a')
      await settle()
      expect(shown().map((t) => t.reportId)).toEqual(['r1'])
      expect(asked()).toEqual([1, 1])
      expect(h.store.get('has_reports')).toBe('1')
      byToken('person-a')
      await comeBack()
      expect(asked()).toEqual([1, 2])
    })

    it('named both ways at once: still one request', async () => {
      await openApp()
      byId('person-a')
      byToken('person-a')
      byToken('person-a')
      await settle()
      expect(shown()).toHaveLength(1)
      expect(asked()).toEqual([1, 1])
    })

    it('no reports: not asked again before 24 hours have passed', async () => {
      h.reports.mockReturnValue({ reports: [] })
      await openApp()
      byToken('person-a')
      await settle()
      expect(asked()).toEqual([1, 0])
      await comeBack()
      await openApp()
      byToken('person-a')
      await settle()
      expect(asked()).toEqual([1, 0])
      h.store.set('has_reports', String(Date.now() - DAY))
      await openApp()
      byToken('person-a')
      await settle()
      expect(asked()).toEqual([2, 0])
    })

    it('a request that failed does not count as asked', async () => {
      h.reports.mockReturnValueOnce(null)
      await openApp()
      byToken('person-a')
      await settle()
      await openApp()
      byToken('person-a')
      await settle()
      expect(shown()).toHaveLength(1)
    })

    it('a guest, a person who is only named, and toast: false: nothing is asked for', async () => {
      await openApp()
      byId('person-a')
      await settle()
      await comeBack()
      await openApp({ toast: false })
      byToken('person-a')
      await settle()
      expect(asked()).toEqual([0, 0])
    })

    it.each([['has reports', [{ id: 'r9' }]], ['has none', []]])('the next person signs in after a sign-out: they are asked for themselves, also when the last one %s', async (_, reports) => {
      h.reports.mockReturnValue({ reports })
      news()
      await openApp()
      byToken('person-b')
      await settle()
      sdk().reset()
      await settle()
      h.reports.mockClear().mockReturnValue({ reports: [{ id: 'r1' }] })
      h.getUpdates.mockClear()
      await comeBack()
      expect(asked(), 'a guest now').toEqual([0, 0])
      news(answer)
      byToken('person-a')
      await settle()
      expect(shown()).toHaveLength(1)
      expect(asked()).toEqual([1, 1])
    })

    it('signed out while the request is on its way: nothing of the last person is shown or kept', async () => {
      let answerNow = () => {}
      h.reports.mockImplementationOnce(() => new Promise((r) => { answerNow = () => r({ reports: [{ id: 'r1' }] }) }))
      await openApp()
      byToken('person-a')
      await settle()
      expect(asked()).toEqual([1, 0])
      sdk().reset()
      answerNow()
      await settle()
      expect(shown()).toEqual([])
      expect(asked()).toEqual([1, 0])
      expect(h.store.get('has_reports')).toBeFalsy()
    })
  })

  it('a guest: the answer shows once and is asked for once, also when the app names them later', async () => {
    h.store.set('has_reports', '1')
    await openApp()
    expect(shown()).toHaveLength(1)
    byId('person-a')
    byToken('person-a')
    await settle()
    expect(shown()).toHaveLength(1)
    expect(h.getUpdates).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a sign-out', () => sdk().reset()],
    ['a null token', () => sdk().identifyWithToken(null)],
    ['another person', () => byId('person-b')],
  ])('%s while the request is on its way: nothing of the last person is shown', async (_, change) => {
    await earlierStart('person-a')
    const answers = slowly()
    news()
    await openApp()
    const cb = vi.fn()
    byId('person-a')
    await settle()
    sdk().onReporterUpdate(cb)
    change()
    await answers()
    expect(shown()).toEqual([])
    expect(totals(cb).filter(Boolean)).toEqual([])
  })

  it.each([
    ['a sign-out', () => sdk().reset()],
    ['a null token', () => sdk().identifyWithToken(null)],
    ['another person', () => byId('person-b')],
    ['another person, named the other way much later', () => { vi.spyOn(performance, 'now').mockReturnValue(1e9); byToken('person-b') }],
  ])('%s: the open notice goes, and a listener hears 0', async (_, change) => {
    await earlierStart('person-a')
    await openApp()
    byId('person-a')
    const cb = vi.fn()
    sdk().onReporterUpdate(cb)
    await settle()
    expect(toastNow()).not.toBeNull()
    expect(totals(cb)).toEqual([1])
    news()
    change()
    await settle()
    vi.restoreAllMocks()
    expect(toastNow()).toBeNull()
    expect(cb.mock.calls[1]).toEqual([{ unread_total: 0, latest: [], server_time: expect.any(String) }])
    expect(totals(cb).slice(1).every((n) => n === 0)).toBe(true)
  })

  it('a listener hears the total when the person is confirmed, in the request the notice makes', async () => {
    await earlierStart('person-a')
    await openApp()
    const cb = vi.fn()
    sdk().onReporterUpdate(cb)
    await settle()
    expect(h.getUpdates, 'their reports are closed').not.toHaveBeenCalled()
    byId('person-a')
    await settle()
    expect(totals(cb)).toEqual([1])
    expect(shown()).toHaveLength(1)
    expect(h.getUpdates).toHaveBeenCalledTimes(1)
    await comeBack()
    expect(totals(cb)).toEqual([1, 1])
    expect(h.getUpdates).toHaveBeenCalledTimes(2)
  })

  it('after a sign-out a listener hears 0 at once, and the next person\'s total once they are confirmed', async () => {
    await openApp({ toast: false })
    byId('person-a')
    const cb = vi.fn()
    sdk().onReporterUpdate(cb)
    await settle()
    sdk().reset()
    expect(totals(cb)).toEqual([1, 0])
    await settle()
    news(answer, fix)
    byId('person-b')
    await settle()
    expect(totals(cb)).toEqual([1, 0, 2])
    expect(h.getUpdates).toHaveBeenCalledTimes(2)
  })

  it('an answer that was read: the new total, without another request; a failed one tells nobody', async () => {
    await openApp({ toast: false })
    const cb = vi.fn()
    sdk().onReporterUpdate(cb)
    await settle()
    expect(await sdk().markReportRead('r1')).toBe(1)
    expect(cb).toHaveBeenLastCalledWith({ unread_total: 0, latest: [], server_time: expect.any(String) })
    expect(h.getUpdates).toHaveBeenCalledTimes(1)
    h.read.mockReturnValue(null)
    h.getUpdates.mockResolvedValue(null)
    expect(await sdk().markReportRead('r1')).toBe(0)
    await comeBack()
    expect(totals(cb)).toEqual([1, 0])
  })

  it('nobody listens and the notice is off: nothing is asked for', async () => {
    await earlierStart('person-a')
    await openApp({ toast: false })
    sdk().onReporterUpdate(vi.fn())()
    byId('person-a')
    await comeBack()
    expect(h.getUpdates).not.toHaveBeenCalled()
  })

  it('a visitor whose app passes a null token keeps the notice', async () => {
    h.store.set('has_reports', '1')
    await openApp()
    sdk().identifyWithToken(null)
    await settle()
    expect(toastNow()).not.toBeNull()
    expect(shown()).toHaveLength(1)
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
      : server(url)))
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

  it('tells the open receipt when that report has gone out, and not when an older one has', async () => {
    await submit(503, 'HTTP_503')
    const sentLater = () => { render(); return propsOf(screen, MushiBottomSheet).sentLater }
    h.onSynced!('an older report')
    expect(sentLater()).toBeFalsy()
    const { id } = h.enqueue.mock.calls[0]![0] as { id?: string }
    h.onSynced!(id!)
    expect(sentLater()).toBe(id)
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

// Seen in an app (2026-12-30): a returning person sends a report before the app has confirmed them.
describe('a report sent before the sign-in is confirmed', () => {
  type Sent = { at: number; proof: string | null; body: { reporterToken: string; metadata?: Record<string, unknown> & { user?: { id: string } } } }
  let sent: Sent[]
  let begun: number
  let online: boolean
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  beforeEach(() => {
    sent = []
    online = true
    h.store.clear()
    h.enqueue.mockClear()
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/v1/reports')) return server(url)
      if (!online) return Response.json({ ok: false, error: { code: 'HTTP_503' } }, { status: 503, headers: { 'Retry-After': '600' } })
      sent.push({ at: Date.now() - begun, proof: new Headers(init!.headers).get('X-Mushi-User-Token'), body: JSON.parse(String(init!.body)) })
      return Response.json({ ok: true, data: { reportId: 'x' } })
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  /** An earlier start, where person-a signed in and sent a report; then the app starts again and Send is pressed. */
  async function remembered(): Promise<string> {
    await openApp()
    sdk().identify('person-a')
    await settle()
    await send()
    const theirs = sent.splice(0)[0]!.body.reporterToken
    await openApp()
    return theirs
  }
  const send = () => {
    begun = Date.now()
    return (sdk() as unknown as { submitReport(r: object): Promise<{ ok: boolean; queued?: boolean }> }).submitReport({ description: 'The pay button does nothing', category: 'bug' })
  }

  it.each([
    ['identifyWithToken()', () => sdk().identifyWithToken(tokenFor('person-a')), true],
    ['identify()', () => sdk().identify('person-a'), false],
    ['a null token first, as while an app looks up the session', () => { sdk().identifyWithToken(null); sdk().identifyWithToken(tokenFor('person-a')) }, true],
  ])('the same person, confirmed after 1 s by %s: it is theirs', async (_, signIn, byToken) => {
    const theirs = await remembered()
    const outcome = send()
    await wait(1_000)
    signIn()
    expect(await outcome).toEqual({ ok: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body.reporterToken).toBe(theirs)
    expect(sent[0]!.body.metadata).toMatchObject({ user: { id: 'person-a' }, userId: 'person-a' })
    expect(sent[0]!.proof).toBe(byToken ? tokenFor('person-a') : null)
  })

  it("nobody is confirmed: it goes out after about 3 s, as nobody's", async () => {
    const theirs = await remembered()
    expect(await send()).toEqual({ ok: true })
    expect(sent[0]!.at).toBeGreaterThan(2_500)
    expect(sent[0]!.at).toBeLessThan(4_000)
    expect(sent[0]!.body.reporterToken).not.toBe(theirs)
    expect(sent[0]!.body.metadata?.user).toBeUndefined()
  })

  it.each([
    ['another person signs in', () => { sdk().identify('person-b'); sdk().identifyWithToken(tokenFor('person-b')) }],
    ['the same person, then another one', () => { sdk().identify('person-a'); sdk().identify('person-b') }],
    ['reset()', () => sdk().reset()],
  ])("%s meanwhile: it is nobody's, and they get nothing of the last person", async (_, change) => {
    const theirs = await remembered()
    const outcome = send()
    await wait(1_000)
    change()
    expect(await outcome).toEqual({ ok: true })
    const [waited] = sent.splice(0)
    expect(JSON.stringify(waited!.body)).not.toMatch(/person-a|person-b/)
    expect(waited!.proof).toBeNull()
    await send()
    expect(new Set([theirs, waited!.body.reporterToken, sent[0]!.body.reporterToken]).size, 'three different keys').toBe(3)
  })

  it('a new guest: no wait, and the key they keep', async () => {
    await openApp()
    await send()
    await send()
    expect(sent.map((s) => s.at < 800)).toEqual([true, true])
    expect(sent[0]!.body.reporterToken).toBe(sent[1]!.body.reporterToken)
  })

  // Android stops the timers of an app in the background: only the change itself can end the wait.
  it('the app goes to the background while it waits: it goes out at once, with every timer stopped', async () => {
    const theirs = await remembered()
    const realTimeout = globalThis.setTimeout.bind(globalThis)
    const outcome = send()
    await wait(500)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await new Promise((r) => { realTimeout(r, 200) })
      expect(sent).toHaveLength(0)
      h.foreground.forEach((cb) => cb('background'))
      await new Promise((r) => { realTimeout(r, 50) })
      expect(sent).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
    expect(await outcome).toEqual({ ok: true })
    expect(sent[0]!.body.reporterToken).not.toBe(theirs)
  })

  it('somebody else signs in while the app still gathers its details: it stays with the one who wrote it', async () => {
    const theirs = await remembered()
    sdk().identify('person-a')
    await settle()
    const app = sdk() as unknown as { setDiagnosticsProvider(p: () => Promise<object>): void }
    app.setDiagnosticsProvider(async () => (await wait(400), { ok: 1 }))
    const outcome = send()
    await wait(100)
    sdk().identify('person-b')
    await outcome
    expect(sent[0]!.body.reporterToken).toBe(theirs)
    expect(sent[0]!.body.metadata?.user?.id).toBe('person-a')
  })

  it('what the app knew when Send was pressed goes along, nothing of the person who came meanwhile', async () => {
    await remembered()
    const app = sdk() as unknown as { setMetadata(k: string, v: unknown): void; setDiagnosticsProvider(p: () => object): void; addBreadcrumb(b: object): void }
    let plan = 'before'
    app.setDiagnosticsProvider(() => ({ plan }))
    const outcome = send()
    await wait(500)
    sdk().identify('person-b')
    plan = 'plan-of-b'
    app.setMetadata('team', 'team-of-b')
    app.addBreadcrumb({ category: 'custom', level: 'info', message: 'opened the page of b' })
    await outcome
    expect(sent[0]!.body.metadata).toMatchObject({ plan: 'before' })
    expect(JSON.stringify(sent[0]!.body)).not.toMatch(/of-b|of b/)
  })

  it('without a connection: kept as theirs', async () => {
    const theirs = await remembered()
    online = false
    const outcome = send()
    await wait(1_000)
    sdk().identify('person-a')
    expect(await outcome).toMatchObject({ ok: false, queued: true })
    expect(h.enqueue.mock.calls[0]![0]).toMatchObject({ reporterToken: theirs, metadata: { user: { id: 'person-a' } } })
  })
})
