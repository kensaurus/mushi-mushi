/**
 * FILE: packages/server/src/__tests__/screen-pair.test.ts
 * PURPOSE: The branch screen comparison (ADR 0112): a fix is held only on a
 *          confirmed drop past the threshold or a page that stopped loading;
 *          an unchanged picture never counts; anything Mushi could not
 *          compare is Not checked, never a pass. Each case below is the one a
 *          hand-made mutant of screen-pair.ts breaks (see the ADR).
 */

import { describe, expect, it } from 'vitest'
import { checkRunOutput } from '../../supabase/functions/_shared/pr-check.ts'
import { DEFAULT_QUALITY_POLICY, screensCheck } from '../../supabase/functions/_shared/quality-gate.ts'
import { pageSignals } from '../../supabase/functions/_shared/screen-pair-db.ts'
import { UxScorecardFacts } from '../../supabase/functions/_shared/ux-scorecard-io.ts'
import { DEFAULT_SCREEN_DROP, fmtScore, notCheckedSummary, pairVerdict, signalRegressions, type PairPage, type PairSide } from '../../supabase/functions/_shared/screen-pair.ts'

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

  it('a one-off low score is the judge swinging: never a hold, and never a pass either (ADR 0116)', () => {
    // Before ADR 0116 this shipped. Head [4, 7] spreads by 3 on one picture: the judge cannot tell.
    const r = pairVerdict([page('/a', side([7, 7], { shotHash: 'a' }), side([4, 7], { shotHash: 'b' }))])
    expect(r.verdict).toBe('needs_you')
    expect(r.notChecked).toEqual([{ path: '/a', why: 'noisy', spread: 3 }])
    expect(r.line).toBe('Screens: not conclusive on /a (the score varies by ±3 there)')
  })

  it('uses the median: one wild judgment of three does not move it', () => {
    const r = pairVerdict([page('/a', side([7, 7, 7], { shotHash: 'a' }), side([7, 2, 7], { shotHash: 'b' }))], { scoreDrop: 2 })
    // The median is still 7: no drop, so it ships. The mean (5.3) would read a drop on a swinging page: not conclusive.
    expect(r.verdict).toBe('ship')
    expect(r.notChecked).toEqual([])
  })

  it("a noisy page (glot '/' went 6, 3, 8 with no change): a drop of 2 inside its measured spread of 3 is not conclusive", () => {
    const noisy = { ...page('/', side([7, 7], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })), spread: 3 }
    const r = pairVerdict([noisy])
    expect(r.verdict).toBe('needs_you')
    expect(r.notChecked[0]).toMatchObject({ why: 'noisy', spread: 3 })
    // The same drop on a page that judges steadily holds.
    expect(pairVerdict([{ ...noisy, spread: 0.5 }]).verdict).toBe('hold')
    // A drop larger than the page's spread holds even on a noisy page.
    expect(pairVerdict([{ ...page('/', side([8, 8], { shotHash: 'a' }), side([4, 4], { shotHash: 'b' })), spread: 3 }]).verdict).toBe('hold')
    // A page that got better is never "not conclusive".
    expect(pairVerdict([{ ...page('/', side([5, 5], { shotHash: 'a' }), side([7, 7], { shotHash: 'b' })), spread: 3 }]).verdict).toBe('ship')
  })

  it('measured signals hold whatever the judge says: sideways scroll, console errors, contrast, a lost button', () => {
    const sig = (o: Record<string, unknown> = {}) => ({ overflowX: false, consoleErrors: 0, axeSerious: 0, axeRules: [] as string[], controls: ['Save', 'Delete'], ...o })
    const at = (head: Record<string, unknown>) => pairVerdict([page('/s', side([8, 8], { shotHash: 'a', signals: sig() }), side([9, 9], { shotHash: 'b', signals: sig(head) }))])
    expect(at({ overflowX: true }).line).toBe('Screens: /s got worse: it scrolls sideways now (held)')
    expect(at({ consoleErrors: 2 }).detail).toContain('2 more console errors')
    expect(at({ axeSerious: 1, axeRules: ['color-contrast'] }).detail).toContain('1 more serious accessibility problem (color-contrast)')
    expect(at({ controls: ['Save'] }).detail).toContain('a button or link is gone ("Delete")')
    expect(at({}).verdict).toBe('ship')
    // Same picture or not, a measured regression counts.
    expect(pairVerdict([page('/s', side([8], { shotHash: 'x', signals: sig() }), side([8], { shotHash: 'x', signals: sig({ consoleErrors: 1 }) }))]).verdict).toBe('hold')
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
    expect(r.detail).toContain('A page Mushi Mushi could not compare is never a pass.')
  })

  it('nothing captured is Needs you, not a pass', () => {
    const r = pairVerdict([])
    expect(r.verdict).toBe('needs_you')
    expect(r.line).toBe('Screens: not checked (no page was captured)')
  })

  it('a hold still reports what was not checked, and names every other page that got worse', () => {
    const r = pairVerdict([
      page('/a', side([8, 8], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })),
      page('/b', side([7, 7], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' })),
      page('/me', side([6], { signInNeeded: true }), side([6], { signInNeeded: true })),
    ])
    expect(r.verdict).toBe('hold')
    expect(r.worst?.path).toBe('/a')
    expect(r.detail).toContain('Also worse: /b (7 → 5).')
    expect(r.detail).toContain('1 not checked: 1 needs a sign-in.')
  })

  it('says why each page is worse, and counts the ones past the first six', () => {
    const fell = (path: string) => page(path, side([8, 8], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' }))
    const sig = (overflowX: boolean) => ({ overflowX, consoleErrors: 0, axeSerious: 0, axeRules: [] as string[], controls: ['Save'] })
    const wide = page('/wide', side([7], { shotHash: 'a', signals: sig(false) }), side([7], { shotHash: 'b', signals: sig(true) }))
    const gone = page('/gone', side([7]), side([], { broken: true }))
    const r = pairVerdict([fell('/a'), wide, gone, fell('/b'), fell('/c'), fell('/d'), fell('/e')])
    expect(r.worst?.path).toBe('/gone')
    expect(r.detail).toContain('Also worse: /wide (it scrolls sideways now), /a (8 → 5), /b (8 → 5), /c (8 → 5), /d (8 → 5), and 1 more.')
  })

  it('one worse page is not repeated', () => {
    const r = pairVerdict([page('/a', side([8, 8], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' }))])
    expect(r.detail).not.toContain('Also worse')
  })
})

describe('console errors by their words (2026-12-22, yen-yen and glot.it)', () => {
  const sig = (consoleErrors: number, errorTexts?: string[]) => ({ overflowX: false, consoleErrors, axeSerious: 0, axeRules: [] as string[], controls: ['Save'], ...(errorTexts ? { errorTexts } : {}) })
  const FAIL = 'Failed to load resource: http://127.0.0.1:41001/api/me'

  it('does not count the same error printed once more, on another port', () => {
    expect(signalRegressions(sig(3, [FAIL]), sig(4, [FAIL.replace('41001', '41002')]))).toEqual([])
  })
  it('reports a new error with its words, even when the count went down', () => {
    expect(signalRegressions(sig(5, [FAIL]), sig(1, ["TypeError: Cannot read properties of undefined (reading 'map')"]))).toEqual([
      `1 more console error ("TypeError: Cannot read properties of undefined (reading 'map')")`,
    ])
  })
  it('falls back to the count when a side kept no words, or filled its list', () => {
    expect(signalRegressions(sig(3), sig(4, [FAIL]))).toEqual(['1 more console error'])
    const full = Array.from({ length: 20 }, (_, i) => `error ${String.fromCharCode(103 + i)}`)
    expect(signalRegressions(sig(20, full), sig(20, [FAIL]))).toEqual([])
  })
})

describe('a main version that had not finished loading', () => {
  const base = side([5], { shotHash: 'a', unfinished: true })
  it('is not checked: never worse, never a pass', () => {
    const r = pairVerdict([page('/literacy', base, side([8], { shotHash: 'b' }))])
    expect(r.verdict).toBe('needs_you')
    expect(r.detail).toContain('1 had not finished loading on the main version')
  })
  it('still holds a page that no longer loads, and a head that shows less than a loaded main version', () => {
    expect(pairVerdict([page('/a', base, side([8], { shotHash: 'b', broken: true }))]).verdict).toBe('hold')
    const s = (controls: string[]) => ({ overflowX: false, consoleErrors: 0, axeSerious: 0, axeRules: [], controls })
    expect(pairVerdict([page('/a', side([8], { shotHash: 'a', signals: s(['Save']) }), side([8], { shotHash: 'b', unfinished: true, signals: s([]) }))]).verdict).toBe('hold')
  })
})

// ADR 0152: a renamed link held a fix (a guide renamed on purpose, 2026-12-22): its words were gone, its address was not.
describe('a link with new words on the same address', () => {
  type Link = { label: string; to: string }
  const sig = (controls: string[], links?: Link[]) => ({ overflowX: false, consoleErrors: 0, axeSerious: 0, axeRules: [] as string[], controls, ...(links ? { links } : {}) })
  const link = (label: string, to: string): Link => ({ label, to })
  const at = (base: ReturnType<typeof sig>, head: ReturnType<typeof sig>) =>
    pairVerdict([page('/guide', side([8, 8], { shotHash: 'a', signals: base }), side([8, 8], { shotHash: 'b', signals: head }))])

  it('is renamed: a note, not a hold', () => {
    const r = at(sig(['New year', 'Save'], [link('New year', 'n')]), sig(['Year-end money', 'Save'], [link('Year-end money', 'n')]))
    expect(r.verdict).toBe('ship')
    expect(r.line).toBe('Screens: 1 page, none worse')
    expect(r.detail).toContain('Renamed link on /guide, same address: "New year" is now "Year-end money".')
  })

  it('still holds when its address left the page', () => {
    const r = at(sig(['New year'], [link('New year', 'n')]), sig(['Year-end money'], [link('Year-end money', 'other')]))
    expect(r.verdict).toBe('hold')
    expect(r.detail).toContain('a button or link is gone ("New year")')
    expect(r.detail).not.toContain('Renamed')
  })

  it('still holds when one of two links to an address is removed and nothing has new words', () => {
    const base = sig(['FAQ', 'Read the questions'], [link('FAQ', 'f'), link('Read the questions', 'f')])
    expect(at(base, sig(['FAQ'], [link('FAQ', 'f')])).verdict).toBe('hold')
    // Two links gone, one new name: one was renamed, the other is gone.
    const r = at(sig(['A', 'B'], [link('A', 'x'), link('B', 'x')]), sig(['C'], [link('C', 'x')]))
    expect(r.verdict).toBe('hold')
    expect(r.detail).toContain('a button or link is gone ("B")')
    expect(r.detail).toContain('"A" is now "C"')
  })

  it('the same words on two addresses: both need a new name', () => {
    const base = sig(['Read more'], [link('Read more', 'a'), link('Read more', 'b')])
    expect(at(base, sig(['Read A'], [link('Read A', 'a')])).verdict).toBe('hold')
    expect(at(base, sig(['Read A', 'Read B'], [link('Read A', 'a'), link('Read B', 'b')])).verdict).toBe('ship')
  })

  it('a button has no address, so its new words hold as before; so does a capture without addresses', () => {
    expect(at(sig(['Save', 'Guide'], [link('Guide', 'g')]), sig(['Store', 'Guide'], [link('Guide', 'g')])).verdict).toBe('hold')
    expect(at(sig(['New year']), sig(['Year-end money'], [link('Year-end money', 'n')])).verdict).toBe('hold')
    expect(at(sig(['New year'], [link('New year', 'n')]), sig(['Year-end money'])).verdict).toBe('hold')
  })

  it('names three renamed links and counts the rest, and keeps the note beside a hold and an unchecked page', () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const many = at(sig(names.map((n) => `Old ${n}`), names.map((n) => link(`Old ${n}`, n))), sig(names.map((n) => `New ${n}`), names.map((n) => link(`New ${n}`, n))))
    expect(many.detail).toContain('"Old c" is now "New c", and 2 more.')
    const base = side([8, 8], { shotHash: 'a', signals: sig(['Old'], [link('Old', 'o')]) })
    const head = side([8, 8], { shotHash: 'b', signals: sig(['New'], [link('New', 'o')]) })
    expect(pairVerdict([page('/x', base, head), page('/y', null, head)])).toMatchObject({ verdict: 'needs_you', detail: expect.stringContaining('Renamed link on /x') })
  })

  it('the address travels from the stored facts to the comparison', () => {
    const facts = { overflowX: false, consoleErrors: 0, controls: ['Guide'], links: [link('Guide', '0123456789abcdef')] }
    expect(pageSignals(facts)?.links).toEqual(facts.links)
    expect(pageSignals({ ...facts, links: undefined })).not.toHaveProperty('links')
    const stored = UxScorecardFacts.parse({ key: '/', path: '/', label: 'Home', title: 'Home', headings: [], text: 't', settleMs: 1, axe: null, cls: 0, viewport: { width: 1440, height: 900 }, ...facts })
    expect(stored.links).toEqual(facts.links)
  })

  it('facts another driver saved straight from the page are accepted, and the addresses in them are not kept', () => {
    const raw = { key: '/', path: '/', label: 'Home', title: 'Home', headings: [], text: 't', controls: ['Join'], linkAddresses: [['Join', '/invite/secret-token-123']], overflowX: false, consoleErrors: 0, settleMs: 1, axe: null, cls: 0, viewport: { width: 1440, height: 900 } }
    expect(JSON.stringify(UxScorecardFacts.parse(raw))).not.toContain('secret-token-123')
  })

  it('the note reaches the check, on a pass and next to a long reason, past the cut of the table on GitHub', () => {
    const base = side([8, 8], { shotHash: 'a', signals: sig(['Old'], [link('Old', 'o')]) })
    const head = side([8, 8], { shotHash: 'b', signals: sig(['New'], [link('New', 'o')]) })
    const note = 'Renamed link on /x, same address: "Old" is now "New".'
    const policy = { ...DEFAULT_QUALITY_POLICY, mode: 'block' as const }
    const pass = screensCheck([page('/x', base, head)], true, policy, {})
    expect(pass).toMatchObject({ status: 'pass', evidence: { renamed: note } })
    expect(screensCheck([page('/x', base, base)], true, policy, {}).evidence).not.toHaveProperty('renamed')
    const long = { id: 'screens' as const, status: 'not_checked' as const, label: 'Screens', detail: `${'Side by side it is not clear. '.repeat(12)}${note}`, evidence: { renamed: note } }
    for (const item of [{ ...pass, id: 'screens' as const, status: 'pass' as const }, long]) {
      const out = checkRunOutput({ outcome: 'pass', reasons: [], checks: [item] } as never, { mode: 'block', detailsUrl: 'https://example.test' } as never)
      expect(out.summary.split('is now "New"').length - 1).toBe(1)
    }
  })
})

describe('why each page got worse', () => {
  it('is kept for every page that got worse, not only the ones the sentence names', () => {
    const sig = { overflowX: false, consoleErrors: 0, axeSerious: 0, axeRules: [] as string[], controls: [] as string[] }
    const r = pairVerdict([
      page('/dead', side([8, 8], { shotHash: 'a' }), side([], { shotHash: 'b', broken: true })),
      page('/wide', side([8, 8], { shotHash: 'a', signals: sig }), side([8, 8], { shotHash: 'b', signals: { ...sig, overflowX: true } })),
      ...['/a', '/b', '/c', '/d', '/e', '/f'].map((p) => page(p, side([8, 8], { shotHash: 'a' }), side([5, 5], { shotHash: 'b' }))),
      page('/ok', side([8, 8], { shotHash: 'a' }), side([8, 8], { shotHash: 'b' })),
    ])
    expect(r.worse?.map((w) => w.path)).toEqual(['/dead', '/wide', '/a', '/b', '/c', '/d', '/e', '/f'])
    expect(r.worse?.slice(0, 3).map((w) => w.why)).toEqual(['It loaded before the change and does not load with it', 'it scrolls sideways now', 'The score fell from 8 to 5 of 10'])
    expect(pairVerdict([page('/ok', side([8, 8], { shotHash: 'a' }), side([8, 8], { shotHash: 'b' }))])).not.toHaveProperty('worse')
  })
})

describe('helpers', () => {
  it('formats scores with one decimal only when needed, and counts not-checked reasons biggest first', () => {
    expect(fmtScore(7)).toBe('7')
    expect(fmtScore(6.25)).toBe('6.3')
    expect(notCheckedSummary([{ why: 'sign_in' }, { why: 'broken' }, { why: 'sign_in' }])).toBe('2 need a sign-in, 1 did not load without secrets')
  })
})
