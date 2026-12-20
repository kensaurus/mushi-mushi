/**
 * FILE: screens.server-review.test.ts
 * PURPOSE: A folder's review runs on the server once its pictures are stored
 *          (report 7e8b054a: the review ran in the tab, 2 of 70 after 3
 *          minutes, and stopped when the tab closed). The tab only sends the
 *          pictures and then watches; it never scores a screen or closes the
 *          check itself, so closing the tab loses nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; method: string; body: Record<string, unknown>; key?: string }>)
const answers = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const reviewFailures = vi.hoisted(() => ({
  skip: 0,
  left: 0,
  error: { code: 'TIMEOUT', message: 'timed out' } as { code: string; message: string },
  sequence: [] as Array<{ code: string; message: string }>,
}))
vi.mock('./supabase', () => ({
  apiFetchMutate: vi.fn(async (path: string, opts: { method?: string; body?: string; idempotencyKey?: string }) => {
    const body = opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : {}
    calls.push({ path, method: opts.method ?? 'GET', body, key: opts.idempotencyKey })
    if (path === '/v1/ux/captures') {
      const pages = body.pages as Array<{ facts: { key: string } }>
      return { ok: true, data: { runId: '20261213-100000-ab12', uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key}/settled.png`, signedUrl: `https://storage.example/${p.facts.key}` })) } }
    }
    if (path.endsWith('/review')) {
      const sequenced = reviewFailures.sequence.shift()
      if (sequenced) return { ok: false, error: sequenced }
      if (reviewFailures.skip > 0) reviewFailures.skip -= 1
      else if (reviewFailures.left > 0) {
        reviewFailures.left -= 1
        return { ok: false, error: { ...reviewFailures.error } }
      }
      return { ok: true, data: answers.shift() ?? { status: 'done', total: 3, scored: 3, handled: 3, failed: [], step: 'done' } }
    }
    if (path.endsWith('/score')) return { ok: true, data: { score: { overall: 7 } } }
    return { ok: true, data: {} }
  }),
  apiFetch: vi.fn(async () => ({ ok: true, data: {} })),
}))

import { uploadProgressCount, uploadScreens, type UploadProgress } from './screens'

const screen = (i: number) => ({ key: `/p${i}`, file: new Blob(['x']) as unknown as File, facts: { key: `/p${i}`, path: `/p${i}`, label: `Page ${i}`, viewport: { width: 390, height: 844 } } as never })

beforeEach(() => {
  calls.length = 0
  answers.length = 0
  reviewFailures.skip = 0
  reviewFailures.left = 0
  reviewFailures.error = { code: 'TIMEOUT', message: 'timed out' }
  reviewFailures.sequence.length = 0
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
})
afterEach(() => vi.unstubAllGlobals())

describe('a folder is reviewed on the server', () => {
  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('hands the review to the server after the pictures are stored, and never scores or closes from the tab', async () => {
    let release!: (v: { ok: boolean; status: number }) => void
    const gate = new Promise<{ ok: boolean; status: number }>((resolve) => { release = resolve })
    let puts = 0
    vi.stubGlobal('fetch', vi.fn(() => {
      puts += 1
      return puts < 3 ? Promise.resolve({ ok: true, status: 200 }) : gate
    }))
    answers.push(
      { status: 'running', total: 3, scored: 0, handled: 0, failed: [], step: 'score' },
      { status: 'running', total: 3, scored: 1, handled: 2, failed: [{ page: '/p2', why: 'not yet' }], step: 'score' },
      { status: 'running', total: 3, scored: 3, handled: 3, failed: [], step: 'group' },
      { status: 'done', total: 3, scored: 3, handled: 3, failed: [], step: 'done' },
    )
    const seen: UploadProgress[] = []
    const pending = uploadScreens('p1', [screen(1), screen(2), screen(3)], { platform: 'android', app: 'Shop', pollMs: 0 }, (p) => seen.push(p))
    await vi.waitFor(() => expect(puts).toBe(3))
    await Promise.resolve()
    expect(calls.some((c) => c.path.endsWith('/review'))).toBe(false)
    expect(calls.some((c) => c.path.endsWith('/score'))).toBe(false)
    release({ ok: true, status: 200 })
    const r = await pending
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
    const start = calls.find((c) => c.path === '/v1/admin/projects/p1/ux-scorecard/20261213-100000-ab12/review')!
    expect(start.body).toEqual({ app: 'Shop' })
    expect(puts).toBe(3)
    expect(seen.filter((p) => p.step === 'reviewing').every((p) => p.server)).toBe(true)
    const partial = seen.find((p) => p.step === 'reviewing' && p.done === 2)
    expect(partial).toMatchObject({ scored: 1 })
    expect(uploadProgressCount(partial!)).toBe(' · 2 of 3, 1 scored')
    expect(seen.at(-1)).toMatchObject({ step: 'done', server: true })
    expect(r).toEqual({ runId: '20261213-100000-ab12', reviewed: 3, errors: [] })
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('passes on why a close was refused while the server retries', async () => {
    answers.push(
      { status: 'running', total: 1, scored: 1, handled: 1, failed: [], step: 'done', closeError: 'The run is locked.' },
      { status: 'done', total: 1, scored: 1, handled: 1, failed: [], step: 'done' },
    )
    const seen: UploadProgress[] = []
    await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, (p) => seen.push(p))
    expect(seen.some((p) => p.closeError === 'The run is locked.')).toBe(true)
  })

  it("says which screens the server could not review, and a check that did not finish", async () => {
    answers.push({ status: 'done', total: 2, scored: 1, handled: 2, failed: [{ page: '/p2', why: 'The model did not answer.' }], step: 'done' })
    const r = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', pollMs: 0 }, () => {})
    expect(r).toEqual({ runId: '20261213-100000-ab12', reviewed: 1, errors: ['/p2: The model did not answer.'] })
    answers.push({ status: 'stopped', total: 2, scored: 1, handled: 1, failed: [], step: 'score' })
    const stopped = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', pollMs: 0 }, () => {})
    expect(stopped.errors).toEqual(['The review was stopped.'])
    expect(stopped.reviewed).toBe(1)
  })

  it('scores in the browser only when the server verifies that the review route is missing', async () => {
    reviewFailures.left = 1
    reviewFailures.error = { code: 'NOT_FOUND', message: 'No such route.' }
    const missing = await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})
    expect(missing.reviewed).toBe(1)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(1)
    calls.length = 0
    reviewFailures.left = 1
    reviewFailures.error = { code: 'HTTP_ERROR', message: '404: Not Found' }
    await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
  })

  it('retries a lost handoff, and does not score in the browser when the start stays unconfirmed', async () => {
    reviewFailures.left = 1
    answers.push({ status: 'done', total: 1, scored: 1, handled: 1, failed: [], step: 'done' })
    const retried = await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})
    expect(retried).toMatchObject({ reviewed: 1, errors: [] })
    const handoff = calls.filter((c) => c.path.endsWith('/review'))
    expect(handoff).toHaveLength(2)
    expect(handoff[0]?.key).toBeTruthy()
    expect(handoff[1]?.key).toBe(handoff[0]?.key)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
    calls.length = 0
    reviewFailures.left = 5
    reviewFailures.error = { code: 'HTTP_ERROR', message: '503: down' }
    const lost = await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})
    expect(lost).toMatchObject({ reviewed: 0, contact: 'lost' })
    expect(lost.errors[0]).toMatch(/could not confirm it/)
    expect(lost.errors[0]).toMatch(/saved check/)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
    calls.length = 0
    reviewFailures.left = 1
    reviewFailures.error = { code: 'NOT_AN_UPLOAD', message: 'This check is not a folder of screenshots: it runs by itself.' }
    await expect(uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})).rejects.toThrow(/not a folder of screenshots/)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
  })

  it('does not score in the browser when a timed-out handoff retry gets a proxy 404', async () => {
    reviewFailures.sequence.push(
      { code: 'TIMEOUT', message: 'timed out' },
      { code: 'HTTP_ERROR', message: '404: Not Found' },
    )
    const result = await uploadScreens('p1', [screen(1)], { platform: 'web', pollMs: 0 }, () => {})
    expect(result).toMatchObject({ reviewed: 0, contact: 'lost', handoff: 'unconfirmed' })
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
  })

  it('says when progress calls fail, and does not mark the review complete', async () => {
    reviewFailures.skip = 1
    reviewFailures.left = 8
    reviewFailures.error = { code: 'TIMEOUT', message: 'timed out' }
    answers.push({ status: 'running', total: 2, scored: 1, handled: 1, failed: [], step: 'score' })
    const seen: UploadProgress[] = []
    const r = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', pollMs: 0 }, (p) => seen.push(p))
    expect(r).toMatchObject({ reviewed: 0, contact: 'lost' })
    expect(r.errors[0]).toMatch(/lost contact/)
    expect(r.errors[0]).toMatch(/saved check/)
    expect(seen.some((p) => p.step === 'done')).toBe(false)
    expect(seen.at(-1)?.step).toBe('reviewing')
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
  })
})
