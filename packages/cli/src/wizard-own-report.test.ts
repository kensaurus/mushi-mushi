import { afterEach, describe, expect, it, vi } from 'vitest'
import { diagnosisText, waitForDiagnosis } from './wizard-own-report.js'

const ACCESS = { endpoint: 'https://api.test', apiKey: 'k', projectId: 'p' }
const stub = (status: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { status } }), { status: 200 })))
afterEach(() => vi.unstubAllGlobals())

describe('waitForDiagnosis', () => {
  it('ends at the time limit, and the text gives the link', async () => {
    stub('new')
    const found = await waitForDiagnosis(ACCESS, 'r-1', new AbortController().signal, { waitMs: 600, pollMs: 10 })
    expect(found).toEqual({ kind: 'timeout' })
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1)
    expect(diagnosisText({ kind: 'timeout' }, { endpoint: ACCESS.endpoint, consoleBase: 'https://c', link: 'https://c/reports/r-1', noGithub: false, hasButton: true }))
      .toBe('This is taking longer than usual. The answer will be here: https://c/reports/r-1')
  })

  it('looks again after a server error or a dropped connection', async () => {
    const replies = [
      () => new Response('', { status: 503 }),
      () => { throw new TypeError('fetch failed') },
      () => new Response(JSON.stringify({ data: { status: 'classified', summary: 'Save fails' } }), { status: 200 }),
    ]
    vi.stubGlobal('fetch', vi.fn(async () => replies.shift()!()))
    expect(await waitForDiagnosis(ACCESS, 'r-1', new AbortController().signal, { waitMs: 5_000, pollMs: 1 }))
      .toEqual({ kind: 'read', summary: 'Save fails', cause: null })
  })

  it('stops at once on Ctrl-C', async () => {
    stub('new')
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 20)
    const started = Date.now()
    expect(await waitForDiagnosis(ACCESS, 'r-1', stop.signal, { waitMs: 30_000, pollMs: 10_000 })).toEqual({ kind: 'stopped' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})

it('names the hosted service only for the hosted service', () => {
  const where = { consoleBase: 'https://c', link: 'https://c/reports/r-1', noGithub: false, hasButton: true }
  expect(diagnosisText({ kind: 'no-ai' }, { ...where, endpoint: 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api' })).not.toContain('your server')
  expect(diagnosisText({ kind: 'no-ai' }, { ...where, endpoint: 'https://bugs.example.com/api' })).toContain('your server')
})

it('speaks of the report button only where the app has one, and of a missing cause only once', () => {
  const where = { endpoint: ACCESS.endpoint, consoleBase: 'https://c', link: 'https://c/reports/r-1', noGithub: false }
  const cause = { kind: 'read', summary: 'Save fails', cause: 'No handler' } as const
  expect(diagnosisText(cause, { ...where, hasButton: true })).toContain('It only had your one sentence to go on. When someone uses the button in your app')
  expect(diagnosisText(cause, { ...where, hasButton: false })).toMatch(/It only had your one sentence to go on\.$/)
  const none = diagnosisText({ ...cause, cause: null }, { ...where, hasButton: false })
  expect(none).toMatch(/could not tell the cause from one sentence\. That happens\.\nFull report: \S+$/)
})
