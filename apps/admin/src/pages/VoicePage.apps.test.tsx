/**
 * @vitest-environment jsdom
 *
 * What was spoken or typed for one app never goes to another (lead, 2026-12-25): for an agency that is
 * another customer. The real page and the real voice client; only the server is made up.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const SHOP = '1000000a-0000-4000-8000-000000000001'
const BANK = '1000000a-0000-4000-8000-000000000002'
const at = vi.hoisted(() => ({ open: '', sent: [] as Array<{ path: string; app: string; key: string }>, wait: null as Promise<void> | null, answers: true }))
const lost = { ok: false, error: { code: 'NETWORK_ERROR', message: 'No connection.' } }

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeTenantHeaders: () => ({ 'X-Mushi-Project-Id': at.open }),
  apiFetchMutate: async (_: string, o: { headers: Record<string, string> }) => {
    const app = o.headers['X-Mushi-Project-Id']
    return { ok: true, data: { bucket: 'b', path: `${app}/x.m4a`, signedUrl: 'https://storage.example/u', token: 't', mime: 'audio/mp4' } }
  },
  apiFetch: async (path: string, o: { headers: Record<string, string>; idempotencyKey: string }) => {
    at.sent.push({ path, app: o.headers['X-Mushi-Project-Id']!, key: o.idempotencyKey })
    await at.wait
    return at.answers ? { ok: true, data: { session: { id: 's1', status: 'awaiting_confirm', transcript: 'the button is dead', confirm_token: 'vc_x', expires_at: null } } } : lost
  },
  supabase: { storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) } },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => at.open }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: (id: string) => ({ activeProject: { project_name: id === SHOP ? 'Shop' : 'Bank' } }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.includes('settings') ? { voice_intake_enabled: true } : { sessions: [] }, loading: false, error: null, reload: () => {}, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/voice/PushNotifyCard', () => ({ PushNotifyCard: () => null }))

import { ToastProvider } from '../lib/toast'
import { VoicePage } from './VoicePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
const show = (app: string) => {
  at.open = app
  return act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/voice'] }, createElement(ToastProvider, null, createElement(VoicePage)))))
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const press = (name: string) => act(async () => button(name)!.click())
const speak = () => {
  const input = host.querySelector<HTMLInputElement>('[data-testid="voice-upload-input"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['abc'], 'memo.m4a', { type: 'audio/mp4' })] })
  return act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
}
const type = (words: string) =>
  act(async () => {
    const field = host.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  Object.assign(at, { sent: [], wait: null, answers: true })
  window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('a recording that failed for one app waits for that app, and goes there under the same number', async () => {
  at.answers = false
  await show(SHOP)
  await speak()
  expect(host.querySelector('[data-testid="voice-unsent-file"]')!.textContent).toBe('Not sent, for Shop: memo.m4a · 3 BSend again')
  await show(BANK)
  expect(button('Send again')).toBeUndefined()
  const row = host.querySelector('[data-testid="voice-other-app"]')!
  expect(row.textContent).toBe('Not sent, for Shop: memo.m4a · 3 BOpen Shop to send it.')
  expect(row.querySelector('a')!.getAttribute('href')).toBe(`/voice?project=${SHOP}`)
  expect(at.sent).toHaveLength(1)
  at.answers = true
  await show(SHOP)
  await press('Send again')
  expect(at.sent[1]).toEqual(at.sent[0])
  expect(at.sent[1]!.app).toBe(SHOP)
  expect(host.textContent).not.toContain('Not sent')
})

it('typed words that failed are there for their app only, and go there under the same number', async () => {
  at.answers = false
  await show(SHOP)
  await press('Type it instead')
  await type('the login button does nothing')
  await press('Send text')
  await show(BANK)
  expect(host.querySelector('textarea')!.value).toBe('')
  await show(SHOP)
  expect(host.querySelector('textarea')!.value).toBe('the login button does nothing')
  at.answers = true
  await press('Send text')
  expect(at.sent.map((s) => s.app)).toEqual([SHOP, SHOP])
  expect(at.sent[1]!.key).toBe(at.sent[0]!.key)
  expect(host.querySelector('textarea')!.value).toBe('')
})

it('what arrived for one app is not shown for confirming under another', async () => {
  await show(SHOP)
  let answer = () => {}
  at.wait = new Promise((done) => { answer = done })
  await speak()
  await show(BANK)
  await act(async () => answer())
  expect(at.sent.map((s) => s.app)).toEqual([SHOP])
  expect(host.querySelector('[data-testid="voice-session-result"]')).toBeNull()
  expect(document.body.textContent).toContain('Open Shop to read the words and confirm them.')
  await show(SHOP)
  await speak()
  expect(host.querySelector('[data-testid="voice-session-result"]')).toBeTruthy()
  // Its yes is the one filled button now, not the record button above it.
  expect([...host.querySelectorAll('button.bg-brand')].map((b) => b.textContent)).toEqual(['Confirm and start'])
  await show(BANK)
  expect(host.querySelector('[data-testid="voice-session-result"]')).toBeNull()
})

it('a recording begun for one app is not sent when it ends under another', async () => {
  const recorders: Array<{ onstop: () => void; ondataavailable: (e: { data: Blob }) => void }> = []
  class Recorder {
    static isTypeSupported = () => true
    state = 'recording'
    mimeType = 'audio/webm'
    onstop = () => {}
    ondataavailable = (_: { data: Blob }) => {}
    constructor() { recorders.push(this) }
    start() {}
    stop() { this.ondataavailable({ data: new Blob(['abc']) }); this.onstop() }
  }
  vi.stubGlobal('MediaRecorder', Recorder)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } })
  await show(SHOP)
  await press('Tap to talk')
  await show(BANK)
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Stop'))!.click())
  expect(at.sent).toEqual([])
  expect(host.querySelector('[data-testid="voice-other-app"]')!.textContent).toContain('for Shop')
})
