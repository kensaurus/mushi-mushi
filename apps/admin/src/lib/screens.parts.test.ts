/**
 * FILE: screens.parts.test.ts
 * PURPOSE: A folder of more screens than one request takes goes in as ONE
 *          check, sent in parts of 60 (live re-score 2026-12-04: a 74-screen
 *          console had to drop 14 pages). The first part opens it for every
 *          screen; later parts add to it; it closes from the pages the server
 *          holds. One part works as before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; body: Record<string, unknown> }>)
vi.mock('./supabase', () => ({
  apiFetchMutate: vi.fn(async (path: string, opts: { method?: string; body?: string }) => {
    const body = opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : {}
    calls.push({ path, body })
    if (path === '/v1/ux/captures') {
      const pages = body.pages as Array<{ facts: { key: string } }>
      return { ok: true, data: { runId: '20261204-120000-ab12', uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key}/settled.png`, signedUrl: `https://storage.example/${p.facts.key}` })) } }
    }
    if (path.endsWith('/score')) return { ok: true, data: { score: { overall: 7 } } }
    if (path.endsWith('/review')) return { ok: true, data: { status: 'done' } }
    return { ok: true, data: {} }
  }),
}))

import { uploadParts, uploadScreens } from './screens'

const screen = (i: number) => ({ key: `/p${i}`, file: new Blob(['x']) as unknown as File, facts: { key: `/p${i}`, path: `/p${i}`, label: `Page ${i}`, viewport: { width: 390, height: 844 } } as never })

beforeEach(() => {
  calls.length = 0
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
})
afterEach(() => vi.unstubAllGlobals())

describe('a check sent in parts', () => {
  it('splits into parts of 60, in order', () => {
    expect(uploadParts([...Array(130).keys()]).map((p) => p.length)).toEqual([60, 60, 10])
    expect(uploadParts([1, 2]).length).toBe(1)
  })

  it('sends 130 screens as one check: the first part holds every screen, the rest add to it, and it closes from the saved pages', async () => {
    const r = await uploadScreens('p1', [...Array(130).keys()].map(screen), { platform: 'web' }, () => {})
    const posts = calls.filter((c) => c.path === '/v1/ux/captures')
    expect(posts.map((c) => (c.body.pages as unknown[]).length)).toEqual([60, 60, 10])
    expect(posts[0]!.body).toMatchObject({ totalPages: 130 })
    expect(posts[0]!.body.runId).toBeUndefined()
    expect(posts.slice(1).every((c) => c.body.runId === '20261204-120000-ab12' && c.body.totalPages === undefined)).toBe(true)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toEqual([])
    expect(calls.some((c) => c.path === '/v1/admin/projects/p1/ux-scorecard/20261204-120000-ab12/review')).toBe(true)
    expect(r).toMatchObject({ runId: '20261204-120000-ab12', reviewed: 130, errors: [] })
  })

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('asks the server to review the folder and does not score screens in this page', async () => {
    const steps: string[] = []
    const r = await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web', app: 'demo' }, (p) => steps.push(p.step))
    expect(calls.filter((c) => c.path.endsWith('/score'))).toEqual([])
    expect(calls.filter((c) => c.path.endsWith('/group'))).toEqual([])
    expect(calls.find((c) => c.body.status === 'done')).toBeUndefined()
    const review = calls.find((c) => c.path === '/v1/admin/projects/p1/ux-scorecard/20261204-120000-ab12/review')
    expect(review?.body).toMatchObject({ app: 'demo' })
    expect(r).toMatchObject({ runId: '20261204-120000-ab12', reviewed: 2, errors: [] })
    expect(steps.at(-1)).toBe('done')
  })

  it('sends a small check in one part, closing with its pages as before', async () => {
    await uploadScreens('p1', [screen(1), screen(2)], { platform: 'web' }, () => {})
    const posts = calls.filter((c) => c.path === '/v1/ux/captures')
    expect(posts.length).toBe(1)
    expect(posts[0]!.body.totalPages).toBeUndefined()
    expect(calls.some((c) => c.path.endsWith('/review'))).toBe(true)
    expect(calls.find((c) => c.body.status === 'done')).toBeUndefined()
  })
})
