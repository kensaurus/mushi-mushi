/**
 * FILE: packages/server/src/__tests__/screen-pair.test.ts
 * PURPOSE: The branch screen comparison (ADR 0112): a fix is held only on a
 *          confirmed drop past the threshold or a page that stopped loading;
 *          an unchanged picture never counts; anything Mushi could not
 *          compare is Not checked, never a pass. Each case below is the one a
 *          hand-made mutant of screen-pair.ts breaks (see the ADR).
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SCREEN_DROP, fmtScore, notCheckedSummary, pairVerdict, type PairPage, type PairSide } from '../../supabase/functions/_shared/screen-pair.ts'

const side = (judgments: number[], over: Partial<PairSide> = {}): PairSide => ({ judgments, shotHash: null, broken: false, signInNeeded: false, ...over })
const page = (path: string, base: PairSide | null, head: PairSide | null): PairPage => ({ path, base, head })

describe('pairVerdict', () => {
  it('holds on a drop of exactly the threshold, confirmed on both sides, and names it on the row', () => {
    const r = pairVerdict([page('/settings', side([7, 7], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })), page('/', side([8], { shotHash: 'x' }), side([8], { shotHash: 'x' }))])
    expect(DEFAULT_SCREEN_DROP).toBe(2)
    expect(r.verdict).toBe('hold')
    expect(r.line).toBe('Screens: 7 → 5 on /settings (held)')
    expect(r.detail).toContain('fell 2 on two judgments of each side (noise ±0.5; the hold line is 2)')
    expect(r.worst).toMatchObject({ path: '/settings', before: 7, after: 5, drop: 2 })
  })

  it('a drop on one judgment is not a hold: it asks for a second look and is not checked meanwhile', () => {
    const r = pairVerdict([page('/settings', side([7], { shotHash: 'a' }), side([4], { shotHash: 'b' }))])
    expect(r.verdict).toBe('needs_you')
    expect(r.needsConfirm).toEqual(['/settings'])
    expect(r.notChecked).toEqual([{ path: '/settings', why: 'confirming' }])
    expect(r.line).toBe('Screens: a drop on /settings waits for a second look')
  })

  it('averages the two judgments: a one-off low score inside the noise does not hold', () => {
    const r = pairVerdict([page('/a', side([7, 7], { shotHash: 'a' }), side([4, 7], { shotHash: 'b' }))])
    expect(r.verdict).toBe('ship')
    expect(r.line).toBe('Screens: 1 page, none worse')
  })

  it('a drop under the threshold ships; the threshold comes from the app', () => {
    const pages = [page('/a', side([7, 7], { shotHash: 'a' }), side([5.5, 5.5], { shotHash: 'b' }))]
    expect(pairVerdict(pages).verdict).toBe('ship')
    expect(pairVerdict(pages, { scoreDrop: 1 }).verdict).toBe('hold')
  })

  it('an unchanged picture is never compared on its scores', () => {
    const r = pairVerdict([page('/a', side([8, 8], { shotHash: 'same' }), side([3, 3], { shotHash: 'same' }))])
    expect(r.verdict).toBe('ship')
    expect(r.changed).toBe(0)
    expect(r.detail).toBe('No captured page changed its picture.')
  })

  it('a page that loaded before the fix and not after is held at once', () => {
    const r = pairVerdict([page('/billing', side([7], { shotHash: 'a' }), side([], { broken: true }))])
    expect(r.verdict).toBe('hold')
    expect(r.line).toBe('Screens: /billing no longer loads (held)')
    expect(r.worst?.stoppedLoading).toBe(true)
  })

  it('a base that did not load, a sign-in, no base and no score are Not checked: never a pass', () => {
    const ok = page('/ok', side([7, 7], { shotHash: 'a' }), side([7, 7], { shotHash: 'b' }))
    const r = pairVerdict([
      ok,
      page('/data', side([], { broken: true }), side([], { broken: true })),
      page('/me', side([6], { signInNeeded: true }), side([6], { signInNeeded: true })),
      page('/new', null, side([7], { shotHash: 'n' })),
      page('/slow', side([7], { shotHash: 'a' }), side([], { shotHash: 'b' })),
    ])
    expect(r.verdict).toBe('needs_you')
    expect(r.compared).toBe(1)
    expect(r.notChecked.map((n) => n.why).sort()).toEqual(['broken', 'no_base', 'sign_in', 'unscored'])
    expect(r.line).toBe('Screens: not checked on 4 of 5 pages')
    expect(r.detail).toContain('1 of 5 compared, none worse. 4 not checked:')
    expect(r.detail).toContain('A page Mushi could not compare is never a pass.')
  })

  it('nothing captured is Needs you, not a pass', () => {
    const r = pairVerdict([])
    expect(r.verdict).toBe('needs_you')
    expect(r.line).toBe('Screens: not checked (no page was captured)')
  })

  it('a hold still reports what was not checked, and how many more pages got worse', () => {
    const r = pairVerdict([
      page('/a', side([8, 8], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })),
      page('/b', side([7, 7], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })),
      page('/me', side([6], { signInNeeded: true }), side([6], { signInNeeded: true })),
    ])
    expect(r.verdict).toBe('hold')
    expect(r.worst?.path).toBe('/a')
    expect(r.detail).toContain('1 more page got worse.')
    expect(r.detail).toContain('1 not checked: 1 needs a sign-in.')
  })
})

describe('helpers', () => {
  it('formats scores with one decimal only when needed, and counts not-checked reasons biggest first', () => {
    expect(fmtScore(7)).toBe('7')
    expect(fmtScore(6.25)).toBe('6.3')
    expect(notCheckedSummary([{ why: 'sign_in' }, { why: 'broken' }, { why: 'sign_in' }])).toBe('2 need a sign-in, 1 did not load without secrets')
  })
})
