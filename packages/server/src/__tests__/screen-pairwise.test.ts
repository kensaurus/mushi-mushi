/**
 * The side-by-side screen check (ADR 0122 decision 7, release flag
 * pairwise_screen_hold): with the flag on, a confirmed drop past the hold line
 * holds only when the judge, shown both screens 3 times with the order
 * swapped, prefers the old one at least twice. Anything else is Not
 * conclusive or Not checked: never a pass. With the flag off nothing changes.
 */
import { describe, expect, it } from 'vitest'
import { pairVerdict, type PairPage, type PairSide } from '../../supabase/functions/_shared/screen-pair.ts'
import { baseFirst, pagesAwaitingLook, pairwiseOutcome, parsePairwiseAnswer, parsePairwiseRecord, voteOf, type PairVote } from '../../supabase/functions/_shared/screen-pairwise.ts'
import { RELEASE_FLAGS } from '../../supabase/functions/_shared/rollout-flags.ts'
import { QUALITY_POLICY_DEFAULTS, screensCheck } from '../../supabase/functions/_shared/quality-gate.ts'

const side = (judgments: number[], over: Partial<PairSide> = {}): PairSide => ({ judgments, shotHash: null, broken: false, signInNeeded: false, ...over })
const record = (votes: PairVote[], failed?: string) => ({ votes, model: 'judge-1', at: '2026-12-06T00:00:00Z', ...(failed ? { failed } : {}) })
// A confirmed drop of 3 on /settings, past the default hold line of 2.
const dropped = (pairwise?: ReturnType<typeof record> | null): PairPage => ({
  path: '/settings',
  base: side([7, 7], { shotHash: 'a' }),
  head: side([4, 4], { shotHash: 'b' }),
  ...(pairwise === undefined ? {} : { pairwise }),
})

describe('rounds and votes', () => {
  it('swaps the order each round and reads the pick against the side shown first', () => {
    expect([0, 1, 2].map(baseFirst)).toEqual([true, false, true])
    expect(voteOf(0, 'A')).toBe('base')
    expect(voteOf(1, 'A')).toBe('head')
    expect(voteOf(1, 'B')).toBe('base')
    expect(voteOf(2, 'same')).toBe('tie')
  })

  it('reads the judge’s JSON pick, and nothing else', () => {
    expect(parsePairwiseAnswer('Sure. {"better":"B","why":"the old one lost its list"}')).toBe('B')
    expect(parsePairwiseAnswer('{"better":"same"}')).toBe('same')
    expect(parsePairwiseAnswer('{"better":"C"}')).toBeNull()
    expect(parsePairwiseAnswer('B is better')).toBeNull()
  })

  it('the old screen must win at least 2 of 3; fewer rounds or a failed look decide nothing', () => {
    expect(pairwiseOutcome(null)).toBe('pending')
    expect(pairwiseOutcome(record(['base', 'head', 'base']))).toBe('base')
    expect(pairwiseOutcome(record(['base', 'tie', 'head']))).toBe('not_base')
    expect(pairwiseOutcome(record(['head', 'head', 'head']))).toBe('not_base')
    expect(pairwiseOutcome(record(['base', 'base']))).toBe('failed')
    expect(pairwiseOutcome(record([], 'A screenshot of one side is missing.'))).toBe('failed')
    expect(parsePairwiseRecord({ votes: ['base', 'nonsense', 'head'], at: 'x' })).toEqual({ votes: ['base', 'head'], model: null, at: 'x' })
    expect(parsePairwiseRecord('nope')).toBeNull()
  })
})

describe('pairVerdict with the side-by-side check', () => {
  it('flag off: a confirmed drop holds as before, whatever is stored', () => {
    expect(pairVerdict([dropped(record(['head', 'head', 'head']))]).verdict).toBe('hold')
  })

  it('no look yet: waits for it, Not checked, and lists the page for the sweep', () => {
    const r = pairVerdict([dropped()], { pairwise: true })
    expect(r.verdict).toBe('needs_you')
    expect(r.needsPairwise).toEqual(['/settings'])
    expect(r.compared).toBe(0)
    expect(r.notChecked).toEqual([{ path: '/settings', why: 'comparing' }])
    expect(r.line).toBe('Screens: a drop on /settings waits for a side-by-side look')
  })

  it('the old screen won 2 of 3: holds, and says so', () => {
    const r = pairVerdict([dropped(record(['base', 'head', 'base']))], { pairwise: true })
    expect(r.verdict).toBe('hold')
    expect(r.detail).toContain('side by side the old screen won')
    expect(r.needsPairwise).toEqual([])
  })

  it('a split or the new screen winning is Not conclusive; a failed look is Not checked; never a pass', () => {
    const split = pairVerdict([dropped(record(['base', 'head', 'tie']))], { pairwise: true })
    expect(split.verdict).toBe('needs_you')
    expect(split.notChecked).toEqual([{ path: '/settings', why: 'side_by_side_disagrees' }])
    const failed = pairVerdict([dropped(record([], 'The judge gave no clear answer.'))], { pairwise: true })
    expect(failed.verdict).toBe('needs_you')
    expect(failed.notChecked).toEqual([{ path: '/settings', why: 'side_by_side_failed' }])
  })

  it('a stored check names the pages it still waits on; any other check waits on none', () => {
    expect(pagesAwaitingLook([{ id: 'model' }, { id: 'screens', evidence: { needsPairwise: ['/settings', 3] } }])).toEqual(['/settings'])
    expect(pagesAwaitingLook([{ id: 'screens', evidence: { compared: 1 } }])).toEqual([])
    expect(pagesAwaitingLook(null)).toEqual([])
  })

  it('ships in ring 0: the side-by-side check runs for apps that chose early access', () => {
    expect(RELEASE_FLAGS.find((f) => f.name === 'pairwise_screen_hold')?.stage).toBe('ring0')
  })

  it('a measured signal still holds at once, without asking the judge', () => {
    const lost = { overflowX: false, consoleErrors: 0, axeSerious: 0, axeRules: [], controls: ['Save'] }
    const r = pairVerdict(
      [{ path: '/settings', base: side([7, 7], { shotHash: 'a', signals: lost }), head: side([4, 4], { shotHash: 'b', signals: { ...lost, controls: [] } }) }],
      { pairwise: true },
    )
    expect(r.verdict).toBe('hold')
    expect(r.needsPairwise).toEqual([])
  })
})

// ADR 0122 (lead 2026-12-05): a Mushi fix never times out to a pass or to neutral; it waits for a
// person, and its row says why in plain words.
describe('the fix row when the side-by-side look cannot settle it', () => {
  const policy = { ...QUALITY_POLICY_DEFAULTS, scoreDrop: 2 }
  const check = (p: PairPage, timedOut = false) => screensCheck([p], true, policy, { pairwise: true, pairwiseTimedOut: timedOut })

  it('a look on its way: the row says it waits, and the verdict is asked again', () => {
    const c = check(dropped())
    expect(c).toMatchObject({ status: 'needs_person', label: 'Screens: a drop on /settings waits for a side-by-side look' })
    expect(c.evidence?.needsPairwise).toEqual(['/settings'])
  })

  it('no look within 3 hours: still a person, "Screens not compared — check the screens yourself before approving"', () => {
    const c = check(dropped(), true)
    expect(c.status).toBe('needs_person')
    expect(c.label).toBe('Screens not compared — check the screens yourself before approving')
    expect(c.detail).toContain('did not come within 3 hours of the capture. Check the screens yourself before approving.')
    expect(c.detail).not.toContain('waits for a side-by-side look')
    // No longer awaited: the stored verdict is reused again instead of being re-asked on every merge path.
    expect(c.evidence?.needsPairwise).toEqual([])
    expect((c.evidence?.notChecked as Array<{ why: string }>)[0]!.why).toBe('side_by_side_timed_out')
  })

  it('a look that could not be asked, or did not agree, says what to do too', () => {
    const failed = check(dropped(record([], 'The judge gave no clear answer.')))
    expect(failed).toMatchObject({ status: 'needs_person', label: 'Screens not compared — check the screens yourself before approving' })
    expect(failed.detail).toContain('could not be asked')
    const split = check(dropped(record(['base', 'head', 'tie'])))
    expect(split).toMatchObject({ status: 'needs_person', label: 'Screens: not conclusive on /settings — check the screens yourself before approving' })
  })
})
