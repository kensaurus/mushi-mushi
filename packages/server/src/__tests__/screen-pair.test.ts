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
import { QUALITY_POLICY_DEFAULTS, screensCheck } from '../../supabase/functions/_shared/quality-gate.ts'
import { pageSignals } from '../../supabase/functions/_shared/screen-pair-db.ts'
import { UxScorecardFacts } from '../../supabase/functions/_shared/ux-scorecard-io.ts'
import { compareLoads, type PageSignals } from '../../supabase/functions/_shared/screen-loads.ts'
import { DEFAULT_SCREEN_DROP, fmtScore, notCheckedSummary, mayNeedPairwise, pairVerdict, type PairPage, type PairSide } from '../../supabase/functions/_shared/screen-pair.ts'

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
    expect(at({ consoleErrors: 2, errorTexts: ['Save failed', 'List failed'] }).verdict).toBe('needs_you')
    expect(at({ axeSerious: 1, axeRules: ['color-contrast'] }).detail).toContain('1 more serious accessibility problem (color-contrast)')
    expect(at({ controls: ['Save'] }).detail).toContain('a button or link is gone ("Delete")')
    expect(at({}).verdict).toBe('ship')
    // Same picture or not, a measured regression counts.
    expect(pairVerdict([page('/s', side([8], { shotHash: 'x', signals: sig() }), side([8], { shotHash: 'x', signals: sig({ overflowX: true }) }))]).verdict).toBe('hold')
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

  const at = (base: PageSignals, head: PageSignals) => compareLoads([base], [head])
  it('does not count the same error printed once more, on another port', () => {
    expect(at(sig(3, [FAIL]), sig(4, [FAIL.replace('41001', '41002')]))).toEqual({ worse: [], unsure: null })
  })
  it('reports a new error with its words, even when the count went down', () => {
    expect(at(sig(5, [FAIL]), sig(1, ["TypeError: Cannot read properties of undefined (reading 'map')"])).worse).toEqual([
      `1 more console error ("TypeError: Cannot read properties of undefined (reading 'map')")`,
    ])
  })
  it('a higher count without words is not compared: it says nothing about what is new', () => {
    expect(at(sig(3), sig(4, [FAIL]))).toEqual({ worse: [], unsure: 'errors_unnamed' })
    const full = Array.from({ length: 20 }, (_, i) => `error ${String.fromCharCode(103 + i)}`)
    expect(at(sig(20, full), sig(20, [FAIL]))).toEqual({ worse: [], unsure: null })
  })
  it('leaves out requests the network refused: the app has no backend here', () => {
    expect(at(sig(0, []), sig(2, ['Failed to load resource: net::ERR_CONNECTION_REFUSED', 'TypeError: Failed to fetch']))).toEqual({ worse: [], unsure: null })
    expect(at(sig(0, []), sig(1, ['Failed to load resource: the server responded with a status of 404 (Not Found)'])).worse).toHaveLength(1)
  })
})

describe('a page loaded twice on each side', () => {
  const load = (o: Partial<PageSignals> = {}): PageSignals => ({ overflowX: false, consoleErrors: 0, errorTexts: [], axeSerious: 0, axeRules: [], controls: ['Save', 'Delete'], ...o })
  const twice = (first: Partial<PageSignals>, second: Partial<PageSignals> | { missing: 'failed' | 'time' }, over: Partial<PairSide> = {}) =>
    side([8, 8], { shotHash: 'a', signals: load(first), second: 'missing' in second ? { missing: second.missing! } : { signals: load(second as Partial<PageSignals>), broken: false }, ...over })
  const FAULTS: Array<[string, Partial<PageSignals>]> = [
    ['a button removed', { controls: ['Save'] }],
    ['a new error text', { consoleErrors: 1, errorTexts: ['The list could not be saved'] }],
    ['sideways scroll', { overflowX: true }],
    ['a new accessibility problem', { axeSerious: 1, axeRules: ['button-name'] }],
  ]
  it.each(FAULTS)('%s in both loads after the change holds', (_name, fault) => {
    expect(pairVerdict([page('/s', twice({}, {}), twice(fault, fault))]).verdict).toBe('hold')
  })
  it.each(FAULTS)('%s in one load only could not be compared, and neither could one the main version also had once', (_name, fault) => {
    for (const p of [page('/s', twice({}, {}), twice(fault, {})), page('/s', twice({}, {}), twice({}, fault)), page('/s', twice(fault, {}), twice(fault, fault))]) {
      const r = pairVerdict([p])
      expect(r.verdict).toBe('needs_you')
      expect(r.notChecked).toEqual([{ path: '/s', why: 'loads_differ' }])
      expect(r.compared).toBe(0)
    }
  })
  it.each(FAULTS)('%s on a page that never settled could not be compared, on two loads or one', (_name, fault) => {
    const never = { neverSettled: true }
    expect(pairVerdict([page('/s', twice({}, {}), twice(fault, fault, never))]).notChecked).toEqual([{ path: '/s', why: 'still_loading' }])
    expect(pairVerdict([page('/s', side([8], { signals: load(), ...never }), side([8], { signals: load(fault) }))]).notChecked).toEqual([{ path: '/s', why: 'still_loading' }])
  })
  it('a page that hangs in both loads after the change holds, when it finished in both before', () => {
    const hangs = { neverSettled: true, hangs: true }
    const r = pairVerdict([page('/s', twice({}, {}), twice({ controls: [] }, { controls: [] }, hangs))])
    expect(r).toMatchObject({ verdict: 'hold', line: 'Screens: /s got worse: it never finished loading (held)' })
    expect(r.worse).toEqual([{ path: '/s', why: 'it never finished loading' }])
    // The same picture on both sides does not make it fine.
    expect(pairVerdict([page('/s', twice({}, {}), twice({}, {}, hangs))]).verdict).toBe('hold')
  })
  it('slow on both sides, slow once, or only changing its words for ever: could not be compared', () => {
    const hangs = { neverSettled: true, hangs: true }
    const less = { controls: [] }
    const why = (base: PairSide, head: PairSide) => pairVerdict([page('/s', base, head)]).notChecked
    expect(why(twice({}, {}, { neverSettled: true }), twice(less, less, hangs))).toEqual([{ path: '/s', why: 'still_loading' }])
    expect(why(twice({}, {}, hangs), twice(less, less, hangs))).toEqual([{ path: '/s', why: 'still_loading' }])
    expect(why(twice({}, {}), twice(less, less, { neverSettled: true }))).toEqual([{ path: '/s', why: 'still_loading' }])
    // One load a side (an older worker) proves no hang.
    expect(why(side([8], { signals: load() }), side([8], { signals: load(less), ...hangs }))).toEqual([{ path: '/s', why: 'still_loading' }])
  })
  it('what flickers on both sides is no difference', () => {
    expect(pairVerdict([page('/s', twice({ controls: ['Save'] }, {}), twice({}, { controls: ['Save'] }))]).verdict).toBe('ship')
  })
  it('a page that no longer loads holds only when both loads fail, settled or not', () => {
    const second = (broken: boolean): Partial<PairSide> => ({ second: { signals: load(), broken } })
    const good = twice({}, {})
    expect(pairVerdict([page('/s', { ...good, neverSettled: true }, side([], { broken: true, ...second(true) }))]).verdict).toBe('hold')
    expect(pairVerdict([page('/s', good, side([], { broken: true, ...second(false) }))]).notChecked).toEqual([{ path: '/s', why: 'loads_differ' }])
    expect(pairVerdict([page('/s', good, side([8], second(true)))]).notChecked).toEqual([{ path: '/s', why: 'loads_differ' }])
    expect(pairVerdict([page('/s', side([], { broken: true, ...second(true) }), good)]).notChecked).toEqual([{ path: '/s', why: 'broken' }])
  })
  it('a second load that failed or did not fit could not be compared, whatever the first one shows', () => {
    expect(pairVerdict([page('/s', twice({}, {}), twice({ controls: [] }, { missing: 'failed' }))]).notChecked).toEqual([{ path: '/s', why: 'second_failed' }])
    expect(pairVerdict([page('/s', twice({}, { missing: 'time' }), twice({}, {}))]).notChecked).toEqual([{ path: '/s', why: 'time_up' }])
  })
  it('an accessibility check that did not run in one load proves nothing new', () => {
    const fault = { axeSerious: 1, axeRules: ['button-name'] }
    expect(pairVerdict([page('/s', twice({ axeMissing: true }, {}), twice(fault, fault))]).notChecked).toEqual([{ path: '/s', why: 'loads_differ' }])
  })
  it('a score drop on a page that never settled could not be compared', () => {
    expect(pairVerdict([page('/s', side([8, 8], { shotHash: 'a', neverSettled: true }), side([4, 4], { shotHash: 'b' }))]).notChecked).toEqual([{ path: '/s', why: 'still_loading' }])
  })
  it('says which pages, why, how often each was loaded and what to do, and never worse or fine', () => {
    const fault = { controls: ['Save'] }
    const r = pairVerdict([
      page('/words', twice({}, {}), twice(fault, fault, { neverSettled: true })),
      page('/a', twice({}, {}), twice(fault, {})),
      page('/b', twice({}, {}), twice(fault, {})),
    ])
    expect(r.line).toBe('Screens: 3 of 3 pages could not be compared')
    expect(r.detail).toBe('None of 3 compared. Could not be compared: /a, /b looked different from one load to the next; /words was still loading after 15 s. Pages are loaded twice on each side. Run it again, or look at the two pictures. A page Mushi Mushi could not compare is never a pass.')
    expect(r.worse).toBeUndefined()
  })
  it('stands beside a real loss, and beside the other reasons', () => {
    const fault = { controls: ['Save'] }
    const pages = [page('/lost', twice({}, {}), twice(fault, fault)), page('/a', twice({}, {}), twice(fault, {})), page('/new', null, twice({}, {}))]
    const r = pairVerdict(pages)
    expect(r.verdict).toBe('hold')
    expect(r.worse!.map((w) => w.path)).toEqual(['/lost'])
    expect(r.detail).toContain('Could not be compared: /a looked different from one load to the next.')
    expect(r.detail).toContain('1 not checked: 1 no base capture.')
    expect(pairVerdict(pages.slice(1)).line).toBe('Screens: not checked on 2 of 2 pages')
  })
})

// 2026-12-24: pages of a phone app were opened in the web app of the same repository, and each showed its not-found page.
describe('an address the web app does not have', () => {
  const load: PageSignals = { overflowX: false, consoleErrors: 0, errorTexts: [], axeSerious: 0, axeRules: [], controls: ['Home'] }
  const seen = (first: boolean, second: boolean | { missing: 'failed' | 'time' }): PairSide =>
    side([8, 8], { shotHash: 'a', signals: load, broken: first, notFound: first, second: typeof second === 'boolean' ? { signals: load, broken: second, notFound: second } : second })
  const there = seen(false, false)
  const nowhere = seen(true, true)

  it('on both sides could not be compared: not worse, not fine, and not blamed on missing secrets', () => {
    const r = pairVerdict([page('/bills', nowhere, nowhere), page('/budgets', nowhere, nowhere), page('/', there, there)])
    expect(r).toMatchObject({ verdict: 'needs_you', compared: 1, worst: null, line: 'Screens: 2 of 3 pages could not be compared' })
    expect(r.notChecked).toEqual([{ path: '/bills', why: 'not_found' }, { path: '/budgets', why: 'not_found' }])
    expect(r.detail).toBe("1 of 3 compared, none worse. Could not be compared: /bills, /budgets don't exist in the web app. A page Mushi Mushi could not compare is never a pass.")
  })
  it('is the same with one load a side, or with a second load that did not fit', () => {
    const once = side([8], { shotHash: 'a', signals: load, broken: true, notFound: true })
    expect(pairVerdict([page('/bills', once, once)]).notChecked).toEqual([{ path: '/bills', why: 'not_found' }])
    expect(pairVerdict([page('/bills', seen(true, { missing: 'time' }), nowhere)]).notChecked).toEqual([{ path: '/bills', why: 'not_found' }])
  })
  it('only with the change is a loss, and says so', () => {
    const r = pairVerdict([page('/pricing', there, nowhere)])
    expect(r.verdict).toBe('hold')
    expect(r.line).toBe('Screens: /pricing now shows the not-found page (held)')
    expect(r.detail).toContain('/pricing opened before this change and shows the not-found page with it.')
    expect(r.worse).toEqual([{ path: '/pricing', why: 'It opened before the change and shows the not-found page with it' }])
    const two = pairVerdict([page('/pricing', there, nowhere), page('/faq', there, nowhere)])
    expect(two.detail).toContain('Also worse: /faq (now shows the not-found page).')
  })
  it('in one load of two is nobody\'s fault yet', () => {
    expect(pairVerdict([page('/pricing', there, seen(true, false))]).notChecked).toEqual([{ path: '/pricing', why: 'loads_differ' }])
    expect(pairVerdict([page('/pricing', there, seen(true, { missing: 'time' }))]).notChecked).toEqual([{ path: '/pricing', why: 'time_up' }])
    expect(pairVerdict([page('/pricing', seen(false, true), nowhere)]).notChecked).toEqual([{ path: '/pricing', why: 'loads_differ' }])
  })
  it('only before the change is a new page', () => {
    const r = pairVerdict([page('/new', nowhere, there)])
    expect(r.notChecked).toEqual([{ path: '/new', why: 'new_page' }])
    expect(r.detail).toContain('1 not checked: 1 is new with this change.')
  })
  it('advises another look only when another page needs one', () => {
    const r = pairVerdict([page('/bills', nowhere, nowhere), page('/a', there, seen(true, false))])
    expect(r.detail).toContain("/bills doesn't exist in the web app")
    expect(r.detail).toContain('Run it again, or look at the two pictures.')
  })
})

describe('addresses left out because they are screens of a phone app', () => {
  const same = page('/', side([8], { shotHash: 'x' }), side([8], { shotHash: 'x' }))
  const left = (path: string, changed: boolean): PairPage => ({ path, base: null, head: null, leftOut: { app: 'apps/mobile', changed } })
  const NOTE = 'Left out: 2 addresses of the phone app in apps/mobile, because the web app does not have them.'
  it('are named with their number and the reason, on a pass too, and count as no page', () => {
    const r = pairVerdict([same, left('/a', false), left('/b', false)])
    expect(r).toMatchObject({ verdict: 'ship', compared: 1, notChecked: [], line: 'Screens: 1 page, none worse' })
    expect(r.detail).toContain(NOTE)
    expect(r.renamed).toBe(NOTE)
  })
  it('are no pass when the change touches the phone app: its screens were not looked at', () => {
    const r = pairVerdict([same, left('/a', true), left('/b', true)])
    expect(r).toMatchObject({ verdict: 'needs_you', compared: 1, line: 'Screens: the phone app was not checked' })
    expect(r.detail).toBe(`1 of 1 web page compared, none worse. This change touches the phone app, and its screens were not opened. ${NOTE}`)
  })
  it('do not hide a loss', () => {
    const r = pairVerdict([page('/x', side([8]), side([], { broken: true })), left('/a', true)])
    expect(r.verdict).toBe('hold')
    expect(r.detail).toContain('Left out: 1 address of the phone app in apps/mobile, because the web app does not have it.')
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
    const policy = { ...QUALITY_POLICY_DEFAULTS, mode: 'block' as const }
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

describe('mayNeedPairwise', () => {
  it('says yes to every page pairVerdict asks a side-by-side look for, over all scores, lines and floors', () => {
    const scores = [2, 4, 5, 6, 7, 9]
    const pairs = [[], ...scores.map((a) => [a]), ...scores.flatMap((a) => scores.map((b) => [a, b]))]
    let asked = 0
    for (const base of pairs) for (const head of pairs) for (const scoreDrop of [1, 2, 5]) for (const floor of [0, 6]) {
      const r = pairVerdict([page('/a', side(base, { shotHash: 'a' }), side(head, { shotHash: 'b' }))], { scoreDrop, floor, pairwise: true })
      if (r.needsPairwise.length === 0) continue
      asked++
      expect(mayNeedPairwise(base, head, { scoreDrop, floor }), JSON.stringify({ base, head, scoreDrop, floor })).toBe(true)
    }
    expect(asked).toBeGreaterThan(100)
    expect(mayNeedPairwise([7, 7], [7, 7], { scoreDrop: 2, floor: 0 })).toBe(false)
    expect(mayNeedPairwise([7], [2, 2], { scoreDrop: 2, floor: 0 })).toBe(false)
  })
})
