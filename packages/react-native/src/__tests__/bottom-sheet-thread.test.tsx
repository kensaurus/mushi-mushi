/**
 * FILE: packages/react-native/src/__tests__/bottom-sheet-thread.test.tsx
 * PURPOSE: Renders MushiBottomSheet and walks the "Your reports" thread
 *          through loading → error → Retry → loaded (Plan 018 success
 *          criterion 6; completeness gap #33). reporter-thread.test.ts covers
 *          the load helpers only; this drives the component itself.
 *
 * OVERVIEW:
 * - The package has no React renderer for Node (no react-dom or
 *   react-test-renderer), and this suite adds no dependency. So `react`'s
 *   hooks are swapped for a small in-test runtime (state slots, refs,
 *   memoised callbacks, effects with dependency checks and cleanup), and the
 *   real component function is called to produce its element tree.
 * - `react-native` primitives are host strings, as in provider.test.tsx;
 *   the tree is walked to read text and to call `onPress`, the way a tap
 *   would.
 * - `useMushiContext` returns a fake client whose thread load is a promise
 *   the test settles by hand, so each state is observed, not just the end.
 */

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import type * as ReactModule from 'react'
import type { ReactElement } from 'react'
import { reporterCategoryLabel, reporterCopy } from '@mushi-mushi/core/reporter-ui'
import type { MushiReporterReport } from '@mushi-mushi/core'
import type { MushiReporterReportDetail, MushiReporterTimelineItem } from '@mushi-mushi/core/reporter-channels'
import { getAvailableLocales, getLocale } from '@mushi-mushi/web/i18n'

// ── Hook runtime ─────────────────────────────────────────────────────────────

type Deps = readonly unknown[] | undefined
interface StateSlot { kind: 'state'; value: unknown; set: (next: unknown) => void }
interface RefSlot { kind: 'ref'; ref: { current: unknown } }
interface MemoSlot { kind: 'memo'; value: unknown; deps: Deps }
interface EffectSlot { kind: 'effect'; deps: Deps; cleanup: (() => void) | undefined }
type Slot = StateSlot | RefSlot | MemoSlot | EffectSlot

// Hoisted: the component's static import pulls in `react` (and so this
// mock's factory) before the module body runs.
const { rt, hooks } = vi.hoisted(() => {
  const rt = {
    slots: [] as unknown[],
    index: 0,
    dirty: false,
    pending: [] as Array<{ slot: unknown; run: () => unknown }>,
  }

  function depsChanged(prev: Deps, next: Deps): boolean {
    if (!prev || !next) return true
    if (prev.length !== next.length) return true
    return prev.some((v, i) => !Object.is(v, next[i]))
  }

  function slotAt<T extends Slot>(make: () => T): T {
    const i = rt.index++
    if (rt.slots[i] === undefined) rt.slots[i] = make()
    return rt.slots[i] as T
  }

  const hooks = {
    useState<T>(init: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const slot = slotAt<StateSlot>(() => {
        const s: StateSlot = {
          kind: 'state',
          value: typeof init === 'function' ? (init as () => T)() : init,
          set: (next) => {
            const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(s.value) : next
            if (!Object.is(value, s.value)) {
              s.value = value
              rt.dirty = true
            }
          },
        }
        return s
      })
      return [slot.value as T, slot.set as (next: T | ((prev: T) => T)) => void]
    },
    useRef<T>(init: T): { current: T } {
      return slotAt<RefSlot>(() => ({ kind: 'ref', ref: { current: init } })).ref as { current: T }
    },
    useCallback<T>(fn: T, deps: Deps): T {
      const slot = slotAt<MemoSlot>(() => ({ kind: 'memo', value: fn, deps }))
      if (depsChanged(slot.deps, deps)) {
        slot.value = fn
        slot.deps = deps
      }
      return slot.value as T
    },
    useEffect(run: () => unknown, deps: Deps): void {
      let fresh = false
      const slot = slotAt<EffectSlot>(() => {
        fresh = true
        return { kind: 'effect', deps, cleanup: undefined }
      })
      if (fresh || depsChanged(slot.deps, deps)) {
        slot.deps = deps
        rt.pending.push({ slot, run })
      }
    },
  }
  return { rt, hooks }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof ReactModule>()
  return { ...real, default: real, ...hooks }
})

// ── react-native host primitives ─────────────────────────────────────────────

// The phone's language, as React Native's own modules give it.
const phone = vi.hoisted(() => ({ language: undefined as string | undefined }))

vi.mock('react-native', () => {
  const animation = () => ({ start: (cb?: () => void) => cb?.() })
  return {
    Modal: 'Modal',
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Image: 'Image',
    TouchableOpacity: 'TouchableOpacity',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    ScrollView: 'ScrollView',
    Animated: {
      View: 'Animated.View',
      Value: class {
        constructor(public value: number) {}
        setValue(v: number) {
          this.value = v
        }
      },
      spring: animation,
      timing: animation,
      parallel: animation,
    },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    StyleSheet: { create: <T,>(styles: T) => styles },
    useWindowDimensions: () => ({ width: 375, height: 812 }),
    Platform: { OS: 'ios' },
    Settings: { get: (key: string) => (key === 'AppleLanguages' && phone.language ? [phone.language] : undefined) },
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => undefined }),
    },
    useColorScheme: () => 'light',
  }
})

// ── Fake client ──────────────────────────────────────────────────────────────

interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const REPORT: MushiReporterReport = {
  id: 'rep-1',
  status: 'classified',
  title: 'Checkout button does nothing',
  created_at: '2026-10-01T10:00:00Z',
}

const client = {
  detailCalls: [] as Array<{ reportId: string; settle: Deferred<unknown> }>,
}

function makeClient() {
  return {
    listMyReports: vi.fn(async () => [REPORT]),
    loadMyReportDetail: vi.fn((reportId: string) => {
      const d = deferred<unknown>()
      client.detailCalls.push({ reportId, settle: d })
      return d.promise
    }),
    markReportRead: vi.fn(async () => 1),
    replyToReport: vi.fn(),
    submitReport: vi.fn(),
    getNotificationPrefs: vi.fn(async () => ({ available: { email: true }, email_verified: false, email_pending: false })),
  }
}
let mushi = makeClient()

vi.mock('../provider', () => ({ useMushiContext: () => mushi }))

import { MushiBottomSheet, type MushiBottomSheetProps } from '../components/MushiBottomSheet'

// No Node types in this package (React Native). Vitest runs from the package folder.
const fs = (await import('node:fs' as string)) as { readdirSync: (p: string) => string[]; readFileSync: (p: string, enc: 'utf8') => string }

// ── Tree helpers ─────────────────────────────────────────────────────────────

interface El {
  type: unknown
  props: Record<string, unknown>
}

function isEl(node: unknown): node is El {
  return typeof node === 'object' && node !== null && 'type' in node && 'props' in node
}

function* walk(node: unknown): Generator<El> {
  if (Array.isArray(node)) {
    for (const n of node) yield* walk(n)
    return
  }
  if (!isEl(node)) return
  yield node
  yield* walk(node.props.children)
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isEl(node)) return textOf(node.props.children)
  return ''
}

let tree: unknown = null
let props: MushiBottomSheetProps

function renderOnce() {
  rt.index = 0
  rt.pending = []
  tree = MushiBottomSheet(props) as ReactElement
  const effects = rt.pending
  rt.pending = []
  for (const { slot, run } of effects) {
    const s = slot as EffectSlot
    s.cleanup?.()
    const out = run()
    s.cleanup = typeof out === 'function' ? (out as () => void) : undefined
  }
}

/** Let promises settle and re-render until state stops changing. */
async function flush() {
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 0))
    if (!rt.dirty) return
    rt.dirty = false
    renderOnce()
  }
  throw new Error('render loop did not settle')
}

function screenText(): string {
  return textOf(tree)
}

function pressByText(label: string) {
  const target = [...walk(tree)].find((el) => typeof el.props.onPress === 'function' && textOf(el).includes(label))
  if (!target) throw new Error(`no pressable with text "${label}" in: ${screenText()}`)
  ;(target.props.onPress as () => void)()
}

function findByA11yLabel(label: string): El | undefined {
  return [...walk(tree)].find((el) => el.props.accessibilityLabel === label)
}

const t = getLocale()
const rc = reporterCopy('en')

async function openThread() {
  props = { visible: true, onClose: () => undefined, preferredTab: 'inbox' }
  renderOnce()
  await flush()
  expect(screenText()).toContain(REPORT.title as string)
  pressByText(REPORT.title as string)
  rt.dirty = false
  renderOnce()
}

beforeEach(() => {
  rt.slots = []
  rt.index = 0
  rt.dirty = false
  rt.pending = []
  client.detailCalls = []
  mushi = makeClient()
})

describe('MushiBottomSheet on any screen', () => {
  it('opens in every orientation the app allows and takes its size from the room it has', () => {
    props = { visible: true, onClose: () => undefined }
    renderOnce()
    const modal = [...walk(tree)].find((el) => el.type === 'Modal')!
    expect(modal.props.supportedOrientations).toEqual(expect.arrayContaining(['portrait', 'landscape-left', 'landscape-right']))
    const sheet = [...walk(tree)].find((el) => el.props.accessibilityViewIsModal)!
    // In normal flow, so the keyboard padding moves it; percent, so a rotation resizes it.
    expect(Object.assign({}, ...(sheet.props.style as object[]))).toMatchObject({ minHeight: '55%', maxHeight: '92%', maxWidth: 560 })
    expect(Object.assign({}, ...(sheet.props.style as object[]))).not.toHaveProperty('position')
  })
})

// Since web 1.42 Send was a bar without a word: the locales had dropped it as unused.
describe('MushiBottomSheet says what every control does', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(getAvailableLocales())('in "%s": the title, Send, and a name on every control', (language) => {
    vi.stubGlobal('navigator', { language })
    props = { visible: true, onClose: () => undefined }
    renderOnce()
    const { panel } = getLocale(language)
    const send = [...walk(tree)].find((el) => el.props.accessibilityRole === 'button' && textOf(el) === panel.send)
    expect(send?.props.accessibilityLabel).toBe(panel.send)
    expect(screenText()).toContain(panel.title)
    const nameless = [...walk(tree)].filter(
      (el) => typeof el.props.onPress === 'function' && !el.props.accessibilityLabel && !textOf(el).trim(),
    )
    expect(nameless).toEqual([])
  })

  // The compiler lets an optional text through, and a screen shows it only when it is drawn.
  it('every text a component takes from the languages is there in each of them', () => {
    const dir = 'src/components/'
    const missing: string[] = []
    let read = 0
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
      // `t.a.b` or `getLocale(…).a.b`, unless a fallback stands right behind it.
      const uses = fs.readFileSync(dir + file, 'utf8').matchAll(/(?:\bt|getLocale\([^)]*\))((?:\.\w+)+)(?!\w|\.\w)(?!\s*(?:\|\||\?\?))/g)
      for (const [, path] of uses) {
        read++
        for (const language of getAvailableLocales()) {
          let text: unknown = getLocale(language)
          for (const key of path.slice(1).split('.')) {
            if (typeof text === 'string') break // a method of the text, such as .replace
            text = (text as Record<string, unknown> | undefined)?.[key]
          }
          if (typeof text !== 'string' || !text.trim()) missing.push(`${file} ${language}${path}`)
        }
      }
    }
    expect(read).toBeGreaterThan(30)
    expect(missing).toEqual([])
  })
})

describe('MushiBottomSheet speaks one language', () => {
  afterEach(() => { phone.language = undefined })

  const formIn = (locale: string | undefined, phoneLanguage: string | undefined) => {
    phone.language = phoneLanguage
    props = { visible: true, onClose: () => undefined, locale }
    renderOnce()
    return screenText()
  }

  it.each([
    ['the app says Thai', 'th', 'ja-JP', 'th'],
    ['the app says nothing, the phone is Japanese', undefined, 'ja-JP', 'ja'],
    ["the app says 'auto', the phone is Japanese", 'auto', 'ja-JP', 'ja'],
    ['the app says English on a Thai phone', 'en', 'th-TH', 'en'],
    ['the phone speaks a language the widget has not', undefined, 'fi-FI', 'en'],
    ['the app says a language the widget has not', 'fi', 'th-TH', 'en'],
  ])('%s', (_, app, phoneLanguage, expected) => {
    const text = formIn(app, phoneLanguage)
    const { panel } = getLocale(expected)
    expect(text).toContain(panel.title)
    expect(text).toContain(panel.send)
    // The category chips come from another table: they must agree.
    expect(text).toContain(reporterCategoryLabel('slow', expected))
  })

  it('shows a change of the app language at the next opening', () => {
    expect(formIn('en', undefined)).toContain(getLocale('en').panel.title)
    props = { ...props, visible: false, locale: 'th' }
    renderOnce()
    props = { ...props, visible: true }
    renderOnce()
    expect(screenText()).toContain(getLocale('th').panel.title)
  })

  it('a change while the form is open keeps what the person did in it', () => {
    props = { visible: true, onClose: () => undefined, locale: 'en', screenshotDataUrl: 'data:image/png;base64,AA' }
    renderOnce()
    const pictures = () => [...walk(tree)].filter((el) => el.type === 'Image').length
    expect(pictures()).toBe(1)
    // The last ✕ is the picture's; the first closes the form.
    const remove = [...walk(tree)].filter((el) => typeof el.props.onPress === 'function' && textOf(el) === '✕').at(-1)!
    ;(remove.props.onPress as () => void)()
    renderOnce()
    expect(pictures()).toBe(0)
    props = { ...props, locale: 'th' }
    renderOnce()
    renderOnce()
    expect(pictures()).toBe(0)
    expect(screenText()).toContain(getLocale('th').panel.title)
  })
})

describe('MushiBottomSheet closed before Send', () => {
  const TEXT = 'The pay button does nothing when I tap it'
  const field = () => findByA11yLabel(t.step3.descriptionPlaceholder)!
  async function show(change: Partial<MushiBottomSheetProps>) {
    props = { ...props, ...change }
    renderOnce()
    await flush()
  }
  /** The provider always passes `closedReports`; a sheet an app renders itself has none. */
  async function typeAndClose(from: Partial<MushiBottomSheetProps> = { closedReports: false }) {
    // The app hides the sheet when it is told that it closed.
    props = { ...from, visible: true, onClose: () => { props = { ...props, visible: false } } }
    await show({})
    ;(field().props.onChangeText as (v: string) => void)(TEXT)
    await flush()
    const modal = [...walk(tree)].find((el) => el.type === 'Modal')!
    ;(modal.props.onRequestClose as () => void)()
    expect(props.visible).toBe(false)
    await show({})
  }

  it('keeps the words for the next opening', async () => {
    await typeAndClose()
    await show({ visible: true })
    expect(field().props.value).toBe(TEXT)
  })

  it('used without the provider, it hears of no sign-out: the words go when it closes', async () => {
    await typeAndClose({})
    await show({ visible: true })
    expect(field().props.value).toBe('')
  })

  it('a sign-out drops them: the next person on this phone never sees them', async () => {
    await typeAndClose()
    await show({ closedReports: true })
    await show({ closedReports: false, visible: true })
    expect(field().props.value).toBe('')
  })

  it('signed out while the form is open: they stay until it closes', async () => {
    await typeAndClose()
    await show({ visible: true })
    await show({ closedReports: true })
    expect(field().props.value).toBe(TEXT)
    await show({ visible: false })
    await show({ closedReports: false, visible: true })
    expect(field().props.value).toBe('')
  })

  it('sent: the next opening is an empty form', async () => {
    await typeAndClose()
    await show({ visible: true })
    mushi.submitReport.mockResolvedValue({ ok: true })
    pressByText(t.panel.send)
    await flush()
    await show({ visible: false })
    await show({ visible: true })
    expect(field().props.value).toBe('')
  })
})

describe('MushiBottomSheet after Send', () => {
  const TEXT = 'The pay button does nothing when I tap it'
  const field = () => [...walk(tree)].find((el) => el.type === 'TextInput')
  const buttons = () => [...walk(tree)].filter((el) => el.type === 'TouchableOpacity' && el.props.accessibilityRole === 'button').map(textOf).filter(Boolean)
  async function send(outcome: () => Promise<unknown>, label = t.panel.send) {
    mushi.submitReport.mockImplementation(outcome)
    props = { visible: true, onClose: () => undefined }
    renderOnce()
    await flush()
    ;(field()!.props.onChangeText as (v: string) => void)(TEXT)
    await flush()
    pressByText(label)
    await flush()
  }
  afterEach(() => { phone.language = undefined })

  it.each(getAvailableLocales().flatMap((language) => [
    [language, 'retrying', 'queuedOffline', 'queuedHint'] as const,
    [language, 'rate_limited', 'rateLimited', 'rateLimitedHint'] as const,
    [language, 'credentials', 'queuedOffline', 'keyRejectedHint'] as const,
  ]))('in "%s", kept on the phone (%s): a receipt that says so, and no second Send', async (language, failureKind, title, hint) => {
    phone.language = language
    const { flows, panel } = getLocale(language)
    const { ui } = reporterCopy(language)
    await send(async () => ({ ok: false, queued: true, failureKind }), panel.send)

    expect(screenText()).toContain(flows.success[title])
    expect(screenText()).toContain(flows.success[hint])
    for (const word of ['✅', ui.receipt, ui.emailOptIn, ui.trackIt]) expect(screenText()).not.toContain(word)
    expect(field(), 'the form is gone').toBeUndefined()
    expect(buttons()).toEqual([ui.done])
    expect(mushi.submitReport).toHaveBeenCalledTimes(1)
    expect(mushi.getNotificationPrefs).not.toHaveBeenCalled()

    // The next report starts with an empty form.
    pressByText(ui.done)
    await flush()
    expect(field()!.props.value).toBe('')
  })

  it('Send pressed again while it is being sent: one report', async () => {
    let arrive = (_: object) => {}
    await send(() => new Promise((r) => { arrive = r }))
    const key = () => [...walk(tree)].find((el) => el.type === 'TouchableOpacity' && textOf(el) === t.widget.submitting)
    expect(key()!.props.disabled).toBe(true)
    arrive({ ok: true })
    await flush()
    expect(mushi.submitReport).toHaveBeenCalledTimes(1)
    expect(screenText()).toContain(rc.ui.receipt)
  })

  it('kept, and gone out while the receipt is still open: it turns into the normal one', async () => {
    await send(async () => ({ ok: false, queued: true, failureKind: 'retrying' }))
    expect(screenText()).toContain(t.flows.success.queuedOffline)
    props = { ...props, sentLater: 'report-1' }
    renderOnce()
    await flush()
    for (const word of ['✅', rc.ui.receipt, rc.ui.emailOptIn, rc.ui.trackIt]) expect(screenText()).toContain(word)
    for (const word of ['⏳', t.flows.success.queuedOffline, t.flows.success.queuedHint]) expect(screenText()).not.toContain(word)
  })

  it.each(getAvailableLocales())('in "%s", "sending too fast" names no time: nothing sends it after a minute', (language) => {
    expect(getLocale(language).flows.success.rateLimitedHint).not.toMatch(/\d|minut|分|นาที/i)
  })

  it.each([
    ['not kept', async () => ({ ok: false, failureKind: 'permanent' })],
    ['a wrong key', async () => ({ ok: false, failureKind: 'credentials' })],
    ['a throw', async () => { throw new Error('boom') }],
  ])('%s: says it was not sent, and the text is still there to send again', async (_, outcome) => {
    await send(outcome)
    expect(screenText()).toContain(t.flows.success.permanentFailed)
    expect(field()!.props.value).toBe(TEXT)
    mushi.submitReport.mockResolvedValue({ ok: true })
    pressByText(t.panel.send)
    await flush()
    expect(mushi.submitReport).toHaveBeenCalledTimes(2)
    expect(screenText()).not.toContain(t.flows.success.permanentFailed)
  })

  it('sent: the receipt with Track it and the email offer, as before', async () => {
    await send(async () => ({ ok: true }))
    for (const word of ['✅', rc.ui.receipt, rc.ui.emailOptIn, rc.ui.trackIt]) expect(screenText()).toContain(word)
    expect(screenText()).not.toContain(t.flows.success.screenshotDropped)
  })

  // One press must not send it twice (seen in the web form on a phone, 2026-12-29).
  const PICTURE = 'data:image/png;base64,AAAA'
  const tab = (word: string) => [...walk(tree)].find((el) => el.props.accessibilityRole === 'tab' && textOf(el).includes(word))!
  /** The box for the words; the receipt has one for an email address. */
  const words = () => findByA11yLabel(t.step3.descriptionPlaceholder)
  const sendButton = () => findByA11yLabel(t.panel.send)
  async function sendWithPicture(outcome: () => Promise<unknown>) {
    await send(outcome)
    // Written again with a picture: `send` renders the sheet without one.
    rt.slots = []
    props = { visible: true, onClose: () => undefined, screenshotDataUrl: PICTURE }
    renderOnce()
    await flush()
    ;(words()!.props.onChangeText as (v: string) => void)(TEXT)
    await flush()
    pressByText(t.panel.send)
    await flush()
    mushi.submitReport.mockClear()
  }
  const pictures = () => [...walk(tree)].filter((el) => el.type === 'Image').length

  it('sent, Track it, back to the form: no words, no picture, nothing to send', async () => {
    await sendWithPicture(async () => ({ ok: true }))
    pressByText(rc.ui.trackIt)
    await flush()
    ;(tab(t.widget.trigger).props.onPress as () => void)()
    await flush()
    expect(words()!.props.value).toBe('')
    expect(pictures()).toBe(0)
    expect(sendButton()!.props.disabled).toBe(true)
  })

  it.each([['sent', async () => ({ ok: true })], ['kept', async () => ({ ok: false, queued: true, failureKind: 'retrying' })]])(
    '%s, Your reports, back: still the receipt, no form', async (_, outcome) => {
      await sendWithPicture(outcome)
      ;(tab(t.flows.reports.title).props.onPress as () => void)()
      await flush()
      ;(tab(t.widget.trigger).props.onPress as () => void)()
      await flush()
      expect(words()).toBeUndefined()
      expect(buttons()).toContain(rc.ui.done)
    })

  it('the app closes the sheet on the receipt: the next opening has an empty form', async () => {
    await send(async () => ({ ok: true }))
    props = { ...props, visible: false }
    renderOnce()
    await flush()
    props = { ...props, visible: true }
    renderOnce()
    await flush()
    expect(words()?.props.value).toBe('')
  })

  it('the app closes the sheet while something is being written: it is still there', async () => {
    await send(async () => ({ ok: false, failureKind: 'permanent' }))
    props = { ...props, visible: false }
    renderOnce()
    await flush()
    props = { ...props, visible: true }
    renderOnce()
    await flush()
    expect(words()!.props.value).toBe(TEXT)
  })

  it('sent without its picture: the receipt says so', async () => {
    await send(async () => ({ ok: true, screenshotDropped: true }))
    for (const word of ['✅', rc.ui.receipt, t.flows.success.screenshotDropped]) expect(screenText()).toContain(word)
  })

  it('kept without its picture: the receipt says both', async () => {
    await send(async () => ({ ok: false, queued: true, failureKind: 'retrying', screenshotDropped: true }))
    for (const word of ['⏳', t.flows.success.queuedHint, t.flows.success.screenshotDropped]) expect(screenText()).toContain(word)
  })
})

describe('MushiBottomSheet thread', () => {
  it('shows a loading skeleton while the thread loads, then the timeline', async () => {
    await openThread()

    // Loading: the labelled skeleton, no error, no Retry.
    expect(findByA11yLabel(t.flows.reports.loading)).toBeDefined()
    expect(screenText()).not.toContain(rc.ui.loadError)
    expect(mushi.loadMyReportDetail).toHaveBeenCalledWith('rep-1')

    const timeline: MushiReporterTimelineItem[] = [
      { kind: 'comment', at: '2026-10-02T10:00:00Z', text: 'Fixed in 1.4 — please update.', custom: true, comment_id: 'c1' },
    ]
    const detail: MushiReporterReportDetail = { report: { id: 'rep-1', status: 'classified' }, timeline } as MushiReporterReportDetail
    client.detailCalls[0].settle.resolve(detail)
    await flush()

    expect(findByA11yLabel(t.flows.reports.loading)).toBeUndefined()
    expect(screenText()).toContain('Fixed in 1.4 — please update.')
    expect(screenText()).toContain(rc.ui.developer)
    // Opening a loaded thread marks it read.
    expect(mushi.markReportRead).toHaveBeenCalledWith('rep-1')
  })

  it('shows the error with a Retry that reloads the thread', async () => {
    await openThread()
    client.detailCalls[0].settle.reject(new Error('network down'))
    await flush()

    // Error: message announced as an alert, skeleton gone, Retry offered.
    expect(screenText()).toContain(rc.ui.loadError)
    const alert = [...walk(tree)].find((el) => el.props.accessibilityRole === 'alert' && textOf(el) === rc.ui.loadError)
    expect(alert).toBeDefined()
    expect(findByA11yLabel(t.flows.reports.loading)).toBeUndefined()
    // A failed load does not mark anything read.
    expect(mushi.markReportRead).not.toHaveBeenCalled()

    // Retry → back to loading, a second request for the same report.
    pressByText(rc.ui.retry)
    rt.dirty = false
    renderOnce()
    expect(findByA11yLabel(t.flows.reports.loading)).toBeDefined()
    expect(screenText()).not.toContain(rc.ui.loadError)
    expect(client.detailCalls.map((c) => c.reportId)).toEqual(['rep-1', 'rep-1'])

    // The retry succeeds with no replies yet.
    client.detailCalls[1].settle.resolve({ report: { id: 'rep-1', status: 'classified' }, timeline: [] })
    await flush()
    expect(screenText()).not.toContain(rc.ui.loadError)
    expect(screenText()).toContain(rc.ui.noReplies)
    expect(mushi.markReportRead).toHaveBeenCalledTimes(1)
  })

  it('keeps Retry available when the retry fails too', async () => {
    await openThread()
    client.detailCalls[0].settle.reject(new Error('down'))
    await flush()
    pressByText(rc.ui.retry)
    rt.dirty = false
    renderOnce()
    client.detailCalls[1].settle.reject(new Error('still down'))
    await flush()
    expect(screenText()).toContain(rc.ui.loadError)
    expect(() => pressByText(rc.ui.retry)).not.toThrow()
    expect(client.detailCalls).toHaveLength(3)
  })

  it('a slow answer for a thread the reporter left does not replace the list', async () => {
    await openThread()
    pressByText(t.widget.back)
    rt.dirty = false
    renderOnce()
    client.detailCalls[0].settle.reject(new Error('late failure'))
    await flush()
    expect(screenText()).not.toContain(rc.ui.loadError)
    expect(screenText()).toContain(REPORT.title as string)
  })
})

// "View" on the notice of an answer.
describe('MushiBottomSheet opened at an answer', () => {
  const OLDER: MushiReporterReport = { id: 'rep-2', status: 'classified', title: 'The map stays grey', created_at: '2026-09-01T10:00:00Z', unread_count: 1 }
  const ANSWER = { report: { id: 'rep-2', status: 'classified' }, timeline: [{ kind: 'comment', at: '2026-10-02T10:00:00Z', text: 'Which phone?', custom: true, comment_id: 'c1' }] }
  const both = (text = screenText()) => [OLDER, REPORT].map((r) => text.indexOf(r.title as string))
  async function openAt(openReportId: string | null | undefined) {
    mushi.listMyReports.mockResolvedValue([REPORT, OLDER])
    props = { visible: true, onClose: () => undefined, preferredTab: 'inbox', openReportId }
    renderOnce()
    await flush()
  }
  const step = async (press: () => void) => { press(); await flush() }

  it('one report: its thread, and Back leads to the list and stays there', async () => {
    await openAt('rep-2')
    expect(client.detailCalls.map((c) => c.reportId)).toEqual(['rep-2'])
    client.detailCalls[0].settle.resolve(ANSWER)
    await flush()
    expect(screenText()).toContain('Which phone?')
    expect(screenText()).toContain(OLDER.title)
    expect(mushi.markReportRead).toHaveBeenCalledWith('rep-2')

    await step(() => pressByText(t.widget.back))
    expect(Math.min(...both())).toBeGreaterThan(-1)
    // The host renders again with a new client object: still the list.
    mushi = { ...mushi }
    renderOnce()
    await flush()
    expect(Math.min(...both())).toBeGreaterThan(-1)
    expect(client.detailCalls).toHaveLength(1)
  })

  it('several reports: the list, the one with news on top though it is older', async () => {
    await openAt(null)
    const [older, newer] = both()
    expect(older).toBeGreaterThan(-1)
    expect(newer).toBeGreaterThan(older)
    expect(client.detailCalls).toEqual([])
  })

  it.each([
    ['the thread does not load', async () => { await openAt('rep-2'); client.detailCalls[0].settle.reject(new Error('down')) }],
    ['the report is not in the list', async () => { await openAt('rep-9') }],
  ])('%s: the list', async (_, open) => {
    await open()
    await flush()
    expect(Math.min(...both())).toBeGreaterThan(-1)
    expect(screenText()).not.toContain(rc.ui.loadError)
  })

  it('the list does not load: says so, with Retry', async () => {
    mushi = { ...mushi, loadMyReports: async () => null } as typeof mushi
    await openAt('rep-2')
    expect(screenText()).toContain(rc.ui.loadError)
    expect(() => pressByText(rc.ui.retry)).not.toThrow()
    expect(client.detailCalls).toEqual([])
  })

  it('replaces the thread that was left open', async () => {
    await openThread()
    client.detailCalls[0].settle.resolve({ ...ANSWER, timeline: [] })
    await flush()
    props = { ...props, visible: false }
    renderOnce()
    await openAt('rep-2')
    expect(client.detailCalls.map((c) => c.reportId)).toEqual(['rep-1', 'rep-2'])
  })

  it('the person went to another tab before the list came: no thread, nothing marked read', async () => {
    const list = deferred<MushiReporterReport[]>()
    mushi.listMyReports.mockReturnValue(list.promise)
    props = { visible: true, onClose: () => undefined, preferredTab: 'inbox', openReportId: 'rep-2' }
    renderOnce()
    await flush()
    await step(() => pressByText(t.widget.trigger))
    list.resolve([REPORT, OLDER])
    await flush()
    expect(client.detailCalls).toEqual([])
  })
})

// EU AI Act Art. 50(1): the Ask tab says it is an AI, and operator props
// (label, greeting) cannot replace or hide that.
describe('MushiBottomSheet Ask tab AI notice', () => {
  const notice = () => [...walk(tree)].find((el) => el.props.testID === 'mushi-ai-notice')

  it('shows the notice at first view and after a reply, whatever the label and greeting', async () => {
    const askAssistant = vi.fn(async () => ({ kind: 'answer' as const, text: 'Tap Settings, then Profile.' }))
    mushi = { ...makeClient(), askAssistant } as typeof mushi
    props = {
      visible: true,
      onClose: () => undefined,
      preferredTab: 'assistant',
      assistantEnabled: true,
      assistantLabel: 'Help',
      assistantGreeting: 'Hi! I am Sam from support.',
    }
    renderOnce()
    await flush()
    expect(textOf(notice())).toBe(t.assistant.aiNotice)
    expect(t.assistant.aiNotice).toMatch(/AI/)
    expect(screenText()).toContain('Hi! I am Sam from support.')

    const input = [...walk(tree)].find((el) => el.type === 'TextInput' && el.props.placeholder === t.assistant.inputPlaceholder)!
    ;(input.props.onChangeText as (v: string) => void)('How do I change my name?')
    rt.dirty = false
    renderOnce()
    pressByText('↑')
    await flush()
    expect(askAssistant).toHaveBeenCalled()
    expect(screenText()).toContain('Tap Settings, then Profile.')
    expect(textOf(notice())).toBe(t.assistant.aiNotice)
  })
})

describe('MushiBottomSheet Ask tab, a question above 2,000 characters', () => {
  it('is not sent: the tab says so and keeps the text', async () => {
    const askAssistant = vi.fn()
    mushi = { ...makeClient(), askAssistant } as typeof mushi
    props = { visible: true, onClose: () => undefined, preferredTab: 'assistant', assistantEnabled: true }
    renderOnce()
    await flush()
    const input = () => [...walk(tree)].find((el) => el.type === 'TextInput' && el.props.placeholder === t.assistant.inputPlaceholder)!
    const long = 'a'.repeat(2_001)
    ;(input().props.onChangeText as (v: string) => void)(long)
    rt.dirty = false
    renderOnce()
    pressByText('↑')
    await flush()
    expect(askAssistant).not.toHaveBeenCalled()
    expect(screenText()).toContain(t.assistant.errors.tooLong.replace('{n}', '2001'))
    expect(input().props.value).toBe(long)
  })
})

describe('MushiBottomSheet while the last person on the device has not signed in again', () => {
  it('says to sign in instead of "nothing yet", and only then', async () => {
    mushi.listMyReports = vi.fn(async () => [])
    props = { visible: true, onClose: () => undefined, preferredTab: 'inbox', closedReports: true }
    renderOnce()
    await flush()
    expect(screenText()).toContain('Sign in to see your reports.')
    expect(screenText()).not.toContain(rc.ui.empty)

    rt.slots = []
    props = { visible: true, onClose: () => undefined, preferredTab: 'inbox' }
    renderOnce()
    await flush()
    expect(screenText()).toContain(rc.ui.empty)
    expect(screenText()).not.toContain('Sign in to see your reports.')
  })
})

describe('MushiBottomSheet AI notices (EU AI Act Art. 50)', () => {
  const byTestId = (id: string) => [...walk(tree)].find((el) => el.props.testID === id)

  it('says once under the list that an AI wrote the titles, only when one did', async () => {
    mushi.listMyReports = vi.fn(async () => [{ ...REPORT, title_ai_generated: true }])
    props = { visible: true, onClose: () => undefined, preferredTab: 'inbox' }
    renderOnce()
    await flush()
    expect(textOf(byTestId('mushi-ai-titles'))).toBe('Titles are written by AI.')

    rt.slots = []
    mushi = makeClient()
    renderOnce()
    await flush()
    expect(screenText()).toContain(REPORT.title as string)
    expect(byTestId('mushi-ai-titles')).toBeUndefined()
  })

  it('the assistant says it is an AI, even with a host greeting', async () => {
    props = { visible: true, onClose: () => undefined, preferredTab: 'assistant', assistantEnabled: true, assistantGreeting: 'Hi! Ask me anything.' }
    renderOnce()
    await flush()
    expect(textOf(byTestId('mushi-ai-notice'))).toBe("You're chatting with an AI, not a person. Answers can be wrong.")
    expect(screenText()).toContain('Hi! Ask me anything.')
  })
})
