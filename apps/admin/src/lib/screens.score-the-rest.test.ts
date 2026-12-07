/**
 * FILE: screens.score-the-rest.test.ts
 * PURPOSE: g17 (hhtp 2026-12-05: the budget held for 1 screen, the capture
 *          took 25, 23 came back as raw 402s). "Score the rest" holds more
 *          budget first (only on the press), then reviews only the screens the
 *          budget left out, stops at the first refusal of the new hold, groups
 *          the causes again and closes the check from the saved pages. The
 *          line and the button say how many and the most it can spend.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as Array<{ path: string; body: Record<string, unknown> }>)
const opts = vi.hoisted(() => ({ refuseHold: false, spentAfter: Infinity }))
const check = vi.hoisted(() => ({
  run: { started_at: '2026-12-05T10:10:37.321+00:00' },
  rows: [{ label: 'Launch screen' }, { label: 'Camera' }],
  unscored: [
    { key: '/pair', label: 'Pair', status: 'blocked', budgetLeft: true, facts: { key: '/pair' }, shots: ['pair/settled.png'] },
    { key: '/scanQR', label: 'ScanQR', status: 'blocked', budgetLeft: true, facts: { key: '/scanQR' }, shots: ['scanQR/settled.png'] },
    { key: '/tokushoho', label: 'Tokushoho', status: 'blocked', budgetLeft: true, facts: { key: '/tokushoho' }, shots: ['tokushoho/settled.png'] },
    // A screen its link did not reach: never sent.
    { key: '/pairing', label: 'Pairing', status: 'blocked', notChecked: true },
    // Looks like the launch screen: sent only by Score it anyway.
    { key: '/frame', label: 'Frame', status: 'blocked', looksLikeHome: true, facts: { key: '/frame' }, shots: ['frame/settled.png'], shotHash: 'aaaaaaaaaaaaaaaa' },
    { key: '/open', label: 'Open', status: 'blocked', looksLikeHome: true, facts: { key: '/open' }, shots: ['open/settled.png'], shotHash: 'aaaaaaaaaaaaaaab' },
  ],
}))
vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: check })),
  apiFetchMutate: vi.fn(async (path: string, o: { body?: string }) => {
    const body = o.body ? (JSON.parse(o.body) as Record<string, unknown>) : {}
    calls.push({ path, body })
    if (path.endsWith('/more-budget')) return opts.refuseHold ? { ok: false, error: { code: 'RUN_BUDGET_RESERVED', message: 'This run needs up to $0.23 of AI budget, and $0.00 is left this month.' } } : { ok: true, data: { screens: 3, reservedUsd: 0.23 } }
    if (path.endsWith('/score')) {
      const n = calls.filter((c) => c.path.endsWith('/score')).length
      return n > opts.spentAfter ? { ok: false, error: { code: 'RUN_BUDGET_SPENT', message: 'spent' } } : { ok: true, data: { score: { overall: 7 } } }
    }
    if (path.endsWith('/group')) return { ok: true, data: { causes: [{ title: 'y' }] } }
    return { ok: true, data: {} }
  }),
}))

import { scoreTheRest, scoreTheRestUsd } from './screens'
import { budgetLeftLine, looksLikeHomeLine, scoreAnywayLabel, scoreTheRestLabel } from '../components/screens/ScreensScoreTheRest'
import { tileStatus } from '../components/screens/ScreensMap'

const RUN = '20261205-101037-33q5'
beforeEach(() => {
  calls.length = 0
  opts.refuseHold = false
  opts.spentAfter = Infinity
})

describe('Score the rest', () => {
  it('holds more budget first, reviews only the screens the budget left out, groups again and closes from the saved pages', async () => {
    const r = await scoreTheRest('p1', RUN, 'help her take photo', () => {})
    expect(calls[0]!.path).toBe(`/v1/admin/projects/p1/ux-scorecard/${RUN}/more-budget`)
    const scored = calls.filter((c) => c.path.endsWith('/score'))
    expect(scored.map((c) => (c.body.facts as { key: string }).key).sort()).toEqual(['/pair', '/scanQR', '/tokushoho'])
    expect(scored[0]!.body.other_pages).toContain('Launch screen')
    expect(calls.some((c) => c.path.endsWith('/group'))).toBe(true)
    expect(calls.find((c) => c.path === `/v1/admin/projects/p1/ux-scorecard/${RUN}`)!.body).toMatchObject({ status: 'done', fromSaved: true, pages: [], causes: [{ title: 'y' }] })
    expect(r).toEqual({ reviewed: 3, errors: [] })
  })

  it('Score it anyway holds budget for, and scores, only the screens named, with their stored picture hash', async () => {
    const r = await scoreTheRest('p1', RUN, 'cheezu', () => {}, ['/frame'])
    expect(calls[0]!.body).toEqual({ keys: ['/frame'] })
    const sent = calls.filter((c) => c.path.endsWith('/score')).map((c) => c.body)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ facts: { key: '/frame' }, shot_hash: 'aaaaaaaaaaaaaaaa', anyway: true })
    expect(r).toEqual({ reviewed: 1, errors: [] })
    expect(scoreAnywayLabel(1)).toBe('Score it anyway (up to $0.13)')
    expect(scoreAnywayLabel(7)).toBe('Score them anyway (7 screens, up to $0.43)')
    expect(looksLikeHomeLine(1)).toMatch(/^1 screen looks like the launch screen/)
  })

  it('spends nothing when the hold is refused, and says why', async () => {
    opts.refuseHold = true
    await expect(scoreTheRest('p1', RUN, 'hhtp', () => {})).rejects.toThrow(/left this month/)
    expect(calls.filter((c) => c.path.endsWith('/score'))).toHaveLength(0)
  })

  it('stops at the first refusal of the new hold and says how many are still left', async () => {
    opts.spentAfter = 1
    const r = await scoreTheRest('p1', RUN, 'hhtp', () => {})
    expect(r.reviewed).toBe(1)
    expect(r.errors[0]).toMatch(/2 screen\(s\) still not scored/)
  })

  it('says how many the budget covered, the most it can spend, and marks each such tile', () => {
    expect(budgetLeftLine(23, 2)).toBe('23 screens were not scored: the AI budget held for this check covered 2 screens.')
    expect(budgetLeftLine(1, 1)).toBe('1 screen was not scored: the AI budget held for this check covered 1 screen.')
    expect(scoreTheRestUsd(23)).toBe(1.23)
    expect(scoreTheRestLabel(23)).toBe('Score the rest (23 screens, up to $1.23)')
    expect(tileStatus({ row: null, budgetLeft: true }, null, { serious: 0, other: 0 })).toBe('Not scored: budget ran out')
    expect(tileStatus({ row: null }, null, { serious: 0, other: 0 })).toBe('Not scored')
  })
})
