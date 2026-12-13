/**
 * FILE: screens.server-review.test.ts
 * PURPOSE: A folder's review runs on the server once its pictures are stored
 *          (report 7e8b054a: the review ran in the tab, 2 of 70 after 3
 *          minutes, and stopped when the tab closed). The tab only sends the
 *          pictures and then watches; it never scores a screen or closes the
 *          check itself, so closing the tab loses nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; method: string; body: Record<string, unknown> }>)
const answers = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('./supabase', () => ({
  apiFetchMutate: vi.fn(async (path: string, opts: { method?: string; body?: string }) => {
    const body = opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : {}
    calls.push({ path, method: opts.method ?? 'GET', body })
    if (path === '/v1/ux/captures') {
      const pages = body.pages as Array<{ facts: { key: string } }>
      return { ok: true, data: { runId: '20261213-100000-ab12', uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key}/settled.png`, signedUrl: `https://storage.example/${p.facts.key}` })) } }
    }
    if (path.endsWith('/review')) return { ok: true, data: answers.shift() ?? { status: 'done', total: 3, scored: 3, failed: [], step: 'done' } }
    if (path.endsWith('/score')) return { ok: true, data: { score: { overall: 7 } } }
    return { ok: true, data: {} }
  }),
  apiFetch: vi.fn(async () => ({ ok: true, data: {} })),
}))

import { uploadScreens, type UploadProgress } from './screens'

const screen = (i: number) => ({ key: `/p${i}`, file: new Blob(['x']) as unknown as File, facts: { key: `/p${i}`, path: `/p${i}`, label: `Page ${i}`, viewport: { width: 390, height: 844 } } as never })

beforeEach(() => {
  calls.length = 0
  answers.length = 0
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
})
afterEach(() => vi.unstubAllGlobals())

describe('a folder is reviewed on the server', () => {
  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('hands the review to the server after the pictures are stored, and never scores or closes from the tab', async () => {
    answers.push(
      { status: 'running', total: 3, scored: 0, failed: [], step: 'score' },
      { status: 'running', total: 3, scored: 2, failed: [], step: 'score' },
      { status: 'running', total: 3, scored: 3, failed: [], step: 'group' },
      { status: 'done', total: 3, scored: 3, failed: [], step: 'done' },
    )
    const seen: UploadProgress[] = []
    const r = await uploadScreens('p1', [screen(1), screen(2), screen(3)], { platform: 'android', app: 'Shop', pollMs: 0 }, (p) => seen.push(p))
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
    const start = calls.find((c) => c.path === '/v1/admin/projects/p1/ux-scorecard/20261213-100000-ab12/review')!
    expect(start.body).toEqual({ app: 'Shop' })
    // Every picture went up before the hand-off.
    const stored = (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    expect(stored).toBe(3)
    expect(seen.filter((p) => p.step === 'reviewing').every((p) => p.server)).toBe(true)
    expect(seen.some((p) => p.step === 'reviewing' && p.done === 2)).toBe(true)
    expect(seen.at(-1)).toMatchObject({ step: 'done', server: true })
    expect(r).toEqual({ runId: '20261213-100000-ab12', reviewed: 3, errors: [] })
  })

  it("says which screens the server could not review, and a check that did not finish", async () => {
    answers.push({ status: 'done', total: 2, scored: 2, failed: [{ page: '/p2', why: 'The model did not answer.' }], step: 'done' })
    const r = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', pollMs: 0 }, () => {})
    expect(r).toEqual({ runId: '20261213-100000-ab12', reviewed: 1, errors: ['/p2: The model did not answer.'] })
    answers.push({ status: 'stopped', total: 2, scored: 1, failed: [], step: 'score' })
    const stopped = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', pollMs: 0 }, () => {})
    expect(stopped.errors).toEqual(['The review was stopped.'])
  })
})
