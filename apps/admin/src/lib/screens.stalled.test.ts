/**
 * FILE: screens.stalled.test.ts
 * PURPOSE: A check with no server to review it (sent from a terminal, or by a
 *          console from before the server reviewed folders) that lost its page
 *          part way (P-UP1, live 2026-12-05: 3 of 10 reviewed, "checking now"
 *          for good): Past checks offers Finish the review (the waiting
 *          screens, then the summary, then the check closes) and Stop it
 *          (closes with what was reviewed and gives the budget back).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; body: Record<string, unknown> }>)
const check = vi.hoisted(() => ({
  run: { started_at: '2026-12-05T04:27:59.03+00:00' },
  rows: [{ label: 'Home' }, { label: 'Fixes' }],
  unscored: [
    { key: '/pipeline', label: 'Pipeline', status: 'pending', facts: { key: '/pipeline', path: '/pipeline', label: 'Pipeline' }, shots: ['pipeline/settled.png'] },
    { key: '/security', label: 'Security', status: 'pending', facts: { key: '/security', path: '/security', label: 'Security' }, shots: ['security/settled.png'] },
    // Not a waiting upload page (a page the capture never loaded): never sent for review.
    { key: '/gone', label: 'Gone', status: 'blocked', note: 'Not reviewed.' },
  ],
}))
vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: check })),
  apiFetchMutate: vi.fn(async (path: string, opts: { method?: string; body?: string }) => {
    const body = opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : {}
    calls.push({ path, body })
    if (path.endsWith('/score')) return { ok: true, data: { score: { overall: 6 } } }
    if (path.endsWith('/group')) return { ok: true, data: { causes: [{ title: 'x' }] } }
    return { ok: true, data: {} }
  }),
}))

import { finishUploadReview, stopUploadReview } from './screens'
import { finishingLine, stalledReviewLine } from '../components/screens/ScreensStalledReview'

const RUN = '20261205-042759-20b5'
beforeEach(() => {
  calls.length = 0
})

describe('a folder review that lost its page', () => {
  it('finishes from the console: each waiting screen with its stored facts and picture, then the summary, then it closes from the saved pages', async () => {
    const steps: string[] = []
    const r = await finishUploadReview('p1', RUN, 'mushi-mushi', (p) => steps.push(`${p.step} ${p.done}/${p.total}`))
    const scored = calls.filter((c) => c.path.endsWith('/score'))
    expect(scored.map((c) => (c.body.facts as { key: string }).key).sort()).toEqual(['/pipeline', '/security'])
    expect(scored.find((c) => (c.body.facts as { key: string }).key === '/security')!.body).toMatchObject({ shots: ['security/settled.png'], app: 'mushi-mushi' })
    expect(scored[0]!.body.other_pages).toContain('Home')
    expect(calls.some((c) => c.path === `/v1/admin/projects/p1/ux-scorecard/${RUN}/group`)).toBe(true)
    const close = calls.find((c) => c.path === `/v1/admin/projects/p1/ux-scorecard/${RUN}`)!
    expect(close.body).toMatchObject({ status: 'done', fromSaved: true, pages: [], started_at: '2026-12-05T04:27:59.03+00:00', causes: [{ title: 'x' }] })
    expect(r).toEqual({ reviewed: 2, errors: [] })
    expect(steps[0]).toBe('reviewing 0/2')
    expect(steps.at(-1)).toBe('done 2/2')
  })

  it('stops with what was reviewed: no review, no summary, the check closes as stopped', async () => {
    const r = await stopUploadReview('p1', RUN, '2026-12-05T04:27:59.03+00:00')
    expect(r.ok).toBe(true)
    expect(calls.map((c) => c.path)).toEqual([`/v1/admin/projects/p1/ux-scorecard/${RUN}`])
    expect(calls[0]!.body).toMatchObject({ status: 'stopped', fromSaved: true, pages: [] })
  })

  it('says how far it got, and asks to keep the page open while it finishes', () => {
    expect(stalledReviewLine({ scored: 3, total: 10 })).toBe('Its review stopped at 3 of 10 screens: the page that started it was closed.')
    expect(stalledReviewLine({ scored: 0, total: 10, by: 'server' })).toBe('Its review never started: the page closed, or the server could not be reached.')
    expect(finishingLine({ step: 'reviewing', done: 2, total: 7 })).toBe('Reviewing 2 of 7 · keep this page open.')
    expect(finishingLine({ step: 'grouping', done: 7, total: 7 })).toBe('Writing the summary… keep this page open.')
  })
})
