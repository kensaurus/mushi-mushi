/**
 * Mushi report edb1cf36: the web fallback had no default API endpoint, so
 * `configure({ projectId, apiKey })` without `endpoint` made every report()
 * throw. It now uses the same default as @mushi-mushi/web.
 */
import { DEFAULT_API_ENDPOINT, reporterConfirmed, reporterSettled } from '@mushi-mushi/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebMushi } from './web'

const CONFIG = { projectId: '00000000-0000-0000-0000-000000000001', apiKey: 'mushi_test_key_abcdefghijklmnop' }

let urls: string[]
let bodies: string[]
beforeEach(() => {
  urls = []
  bodies = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    urls.push(String(input))
    bodies.push(String(init?.body ?? ''))
    return new Response(JSON.stringify({ ok: true, data: { reportId: 'r-1' } }), { status: 200 })
  })
})
afterEach(() => vi.restoreAllMocks())

describe('WebMushi endpoint', () => {
  it('sends reports to the hosted API when no endpoint is configured', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await expect(plugin.report({ description: 'Checkout button does nothing' })).resolves.toEqual({ accepted: true })
    expect(urls).toEqual([`${DEFAULT_API_ENDPOINT}/v1/reports`])
  })

  it('keeps the default after identifyWithToken rebuilds the client', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await plugin.identifyWithToken({ token: 'jwt' })
    await plugin.report({ description: 'Checkout button does nothing' })
    expect(urls[0]).toBe(`${DEFAULT_API_ENDPOINT}/v1/reports`)
  })

  it('uses a self-hosted endpoint when one is set', async () => {
    const plugin = new WebMushi()
    await plugin.configure({ ...CONFIG, endpoint: 'https://self.example/functions/v1/api' })
    await plugin.report({ description: 'Checkout button does nothing' })
    expect(urls[0]).toBe('https://self.example/functions/v1/api/v1/reports')
  })
})

describe('WebMushi screenshot', () => {
  function sentBody(): Record<string, unknown> {
    const call = vi.mocked(globalThis.fetch).mock.calls.find(([u]) => String(u).endsWith('/v1/reports'))!
    return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>
  }

  it('sends the screenshot the app passed in', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await plugin.report({ description: 'Checkout button does nothing', screenshot: 'data:image/png;base64,AAAA' })
    expect(sentBody().screenshotDataUrl).toBe('data:image/png;base64,AAAA')
  })

  it('sends no screenshot unless one is passed in', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await plugin.report({ description: 'Checkout button does nothing' })
    expect(sentBody().screenshotDataUrl).toBeUndefined()
  })
})

describe('WebMushi person change', () => {
  const tokenFor = (sub: string) => `h.${btoa(JSON.stringify({ projectId: CONFIG.projectId, sub })).replace(/=+$/, '')}.s`
  const stored = () => localStorage.getItem(`mushi:reporter-token:${CONFIG.projectId}`)
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('starts a new reporter for another person and on sign-out, not for a refreshed token', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await plugin.report({ description: 'Sent before signing in' })
    const visitor = stored()
    await plugin.identifyWithToken({ token: tokenFor('a') })
    await plugin.identifyWithToken({ token: tokenFor('a') })
    expect(stored()).toBe(visitor)
    await plugin.identifyWithToken({ token: tokenFor('b') })
    const b = stored()
    expect(b).not.toBe(visitor)
    await reporterSettled(CONFIG.projectId)
    // A null token closes B's reports and forgets nothing (a failed refresh is the same person).
    await plugin.identifyWithToken({ token: null })
    expect(stored()).toBe(b)
    expect(reporterConfirmed(CONFIG.projectId)).toBe(false)
    // Someone else next, named the other way: B's token is gone before their first report.
    await plugin.setUser({ user: { id: 'c' } })
    await plugin.report({ description: 'Sent by C after B signed out' })
    const c = stored()
    expect(c).not.toBe(b)
    expect(JSON.parse(bodies.at(-1)!).reporterToken).toBe(c)
    await plugin.setUser({ user: null })
    expect(stored()).not.toBe(c)
  })
})

// Held report 0ff01302: report() sent the description and metadata as given.
describe('WebMushi report text', () => {
  const EMAIL = 'jake@example.com'
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
  const CODE = '4f9c2a71e8'
  const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}`

  it('leaves no email, token or sign-in code in what is sent, and keeps the person', async () => {
    const plugin = new WebMushi()
    await plugin.configure(CONFIG)
    await plugin.setUser({ user: { id: 'u1', email: EMAIL } })
    await plugin.report({ description: TEXT, metadata: { note: TEXT, page: { title: TEXT } } })
    const body = bodies.find((b) => b.includes('"description"'))!
    const sent = JSON.parse(body) as { description: string; metadata: Record<string, unknown> }
    for (const secret of [EMAIL, JWT, CODE]) {
      expect(sent.description, secret).not.toContain(secret)
      expect(JSON.stringify({ ...sent.metadata, user: undefined }), secret).not.toContain(secret)
    }
    expect(sent.metadata.user).toMatchObject({ id: 'u1', email: EMAIL })
  })
})
