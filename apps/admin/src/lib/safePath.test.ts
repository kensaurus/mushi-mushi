/** A one-time token in a request's address reaches no part of what Sentry gets. */
import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => [] as unknown[])
vi.mock('@sentry/react', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addBreadcrumb: (b: unknown) => void seen.push(b),
  captureMessage: (...a: unknown[]) => void seen.push(a),
  captureException: (e: Error, c: unknown) => void seen.push([e.message, c]),
}))
import { safePath } from './safePath'
import { apiFetch, apiFetchRaw } from './supabase'

const PATH = '/v1/invitations/preview?token=S3CRET&lang=en'
let n = 0
afterEach(() => {
  seen.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('safePath', () => {
  it('keeps the names, drops the values', () => {
    expect(safePath(PATH)).toBe('/v1/invitations/preview?token=…&lang=…')
    expect(safePath('/v1/reports?status=open&status=fixed#x')).toBe('/v1/reports?status=…')
    expect(safePath('/v1/reports/1')).toBe('/v1/reports/1')
    expect(safePath('/v1/reports?')).toBe('/v1/reports')
  })
})

describe('a failed request', () => {
  it.each([
    ['500', async () => new Response('{"ok":false}', { status: 500 })],
    ['422, sampled', async () => new Response('{"ok":false}', { status: 422 })],
    ['a network error', async () => { throw new TypeError('Failed to fetch') }],
  ])('%s: the token is in nothing that was recorded', async (_name, answer) => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.stubGlobal('fetch', vi.fn(answer))
    // A path of its own each time: apiFetch stops asking a route that just failed.
    const path = PATH.replace('preview', `preview-${++n}`)
    await apiFetch(path, { cache: 'no-store', scope: 'none' })
    await apiFetchRaw(path).catch(() => undefined)
    expect(seen.length).toBeGreaterThan(1)
    expect(JSON.stringify(seen)).not.toContain('S3CRET')
    expect(JSON.stringify(seen)).toContain('token=…')
  })
})
