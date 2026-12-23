/**
 * FILE: packages/server/src/__tests__/screen-pair-db.test.ts
 * PURPOSE: A fix's screen pair is read from its own base/head captures of the
 *          exact head commit (ADR 0112): another fix's run, an older head or a
 *          plain website check never becomes its baseline. Pages that did not
 *          load or ask for a sign-in are flagged, not scored.
 */

import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { UxScorecardFacts } from '../../supabase/functions/_shared/ux-scorecard-io.ts'
import { pageHealth, pageLoads, pageNotFound, screenPairFor, sidePageKey, splitSidePageKey, unfinishedPages } from '../../supabase/functions/_shared/screen-pair-db.ts'

const P = 'p1'
const FIX = 'fix-1'
const HEAD = 'a'.repeat(40)

const run = (id: string, over: Record<string, unknown> = {}, progress: Record<string, unknown> = {}) => ({
  id,
  project_id: P,
  kind: 'scorecard',
  status: 'done',
  started_at: '2026-12-04T10:00:00Z',
  current_progress: { kind: 'branch_capture', fix_attempt_id: FIX, head_sha: HEAD, pages: [{ path: '/' }, { path: '/settings' }], ...progress },
  ...over,
})
const facts = (title: string, text = 'Settings for your account and team members', controls = ['Save']) => ({ title, headings: [title], text, controls })
const surface = (run_id: string, side: 'base' | 'head', path: string, score: number | null, hash: string, over: Record<string, unknown> = {}) => ({
  run_id, path: sidePageKey(side, path), score, score_confirm: null, capture_hash: hash, facts: facts('Settings'), ...over,
})

describe('pageHealth', () => {
  it('reads error pages, empty bodies and sign-in walls; the sign-in page itself is fine', () => {
    expect(pageHealth(facts('Settings'))).toEqual({ broken: false, signInNeeded: false })
    expect(pageHealth(facts('404: This page could not be found'))).toMatchObject({ broken: true })
    expect(pageHealth(facts('Unhandled Runtime Error'))).toMatchObject({ broken: true })
    expect(pageHealth({ title: 'App', headings: [], text: '', controls: [] })).toMatchObject({ broken: true })
    expect(pageHealth(null)).toMatchObject({ broken: true })
    const wall = { title: 'Sign in to Acme', headings: ['Sign in'], text: 'Welcome back, sign in with your email', controls: ['Email', 'Password', 'Sign in'] }
    expect(pageHealth({ ...wall, path: '/settings' })).toEqual({ broken: false, signInNeeded: true })
    expect(pageHealth({ ...wall, path: '/login' })).toEqual({ broken: false, signInNeeded: false })
  })
})

describe('an address the app does not have', () => {
  it('is known by its status, or by its own words when a static host answers 200', () => {
    expect(pageNotFound({ ...facts('You wandered off the path'), httpStatus: 404 })).toBe(true)
    expect(pageNotFound({ ...facts('Lost'), httpStatus: 410 })).toBe(true)
    expect(pageNotFound({ title: '404 · App', headings: ['This page is not here'], text: 'The link is missing', controls: ['Home'] })).toBe(true)
    expect(pageNotFound(facts('404: This page could not be found'))).toBe(true)
  })
  it('a failure of the server or a page that names 404 further down is not one', () => {
    expect(pageNotFound({ ...facts('Oops'), httpStatus: 500 })).toBe(false)
    expect(pageNotFound({ title: 'Status codes', headings: ['Status codes', '404 Not Found'], text: 'What each code means', controls: [] })).toBe(false)
    expect(pageNotFound(null)).toBe(false)
  })
})

describe('pageLoads', () => {
  const stored = (over: Record<string, unknown> = {}) => ({
    key: '/__head__/s', path: '/s', label: 'S', earlyText: '', settleMs: 900, axe: { critical: 0, serious: 0, rules: [] }, overflowX: false, consoleErrors: 0, cls: 0,
    viewport: { width: 1280, height: 800 }, ...facts('Settings'), ...over,
  })
  const second = { ...facts('Settings'), settleMs: 800, axe: null, overflowX: true, consoleErrors: 1, errorTexts: ['The list could not be saved'], links: [{ label: 'New year', to: 'ab12'.repeat(4) }] }
  it('a page hangs only when both loads ended still loading', () => {
    const at = (first: boolean, again: boolean) => pageLoads(UxScorecardFacts.parse(stored({ settleMs: 25_000, stillLoading: first, second: { ...second, settleMs: 25_000, stillLoading: again } })), '/s')
    expect(at(true, true)).toMatchObject({ neverSettled: true, hangs: true })
    expect(at(true, false).hangs).toBeUndefined()
    expect(at(false, true).hangs).toBeUndefined()
    expect(pageLoads(stored({ settleMs: 25_000, stillLoading: true }), '/s').hangs).toBeUndefined()
  })
  it('the status is stored for both loads and reaches the comparison', () => {
    const kept = UxScorecardFacts.parse(stored({ httpStatus: 404, second: { ...second, httpStatus: 404 } }))
    expect(kept.httpStatus).toBe(404)
    expect(pageLoads(kept, '/s').second).toMatchObject({ broken: true, notFound: true })
  })
  it('the second load and the commit survive the upload, and the second load is measured like the first', () => {
    const kept = UxScorecardFacts.parse(stored({ second, commit: HEAD }))
    expect(kept).toMatchObject({ commit: HEAD, second: { overflowX: true, errorTexts: ['The list could not be saved'] } })
    expect(pageLoads(kept, '/s')).toMatchObject({ second: { broken: false, signals: { overflowX: true, axeMissing: true, controls: ['Save'] } } })
    expect(pageLoads(UxScorecardFacts.parse(stored({ second: { missing: 'time' } })), '/s')).toEqual({ second: { missing: 'time' } })
  })
  it('a load that never settled marks the page, also in a capture that loaded it once', () => {
    expect(pageLoads(stored({ settleMs: 15_385 }), '/s')).toEqual({ neverSettled: true })
    expect(pageLoads(stored({ second: { ...second, settleMs: 16_000 } }), '/s').neverSettled).toBe(true)
    expect(pageLoads(stored(), '/s')).toEqual({})
    expect(pageLoads(null, '/s')).toEqual({})
  })
  it('a second load that shows an error page did not load', () => {
    expect(pageLoads(stored({ second: { ...second, ...facts('500 Internal Server Error') } }), '/s').second).toMatchObject({ broken: true })
  })
})

describe('unfinishedPages', () => {
  const menu = (settleMs: number) => ({ ...facts('App', 'Skip to main content Home Learn Words Me', ['Home', 'Learn']), settleMs })
  it('names the pages that never settled and show only the shared menu', () => {
    const pages = [
      { path: '/account', facts: menu(22_036) },
      { path: '/literacy', facts: { ...menu(21_558), text: 'Skip to main content  Home Learn Words Me ' } },
      { path: '/tones', facts: { ...menu(15_109), text: 'Train your ears' } },
      { path: '/gone', facts: null },
    ]
    expect([...unfinishedPages(pages)]).toEqual(['/account', '/literacy'])
  })
  it('leaves settled pages with the same words alone', () => {
    expect(unfinishedPages([{ path: '/a', facts: menu(900) }, { path: '/b', facts: menu(1200) }]).size).toBe(0)
    expect(unfinishedPages([{ path: '/a', facts: menu(20_000) }, { path: '/b', facts: menu(1200) }]).size).toBe(0)
  })
  it('reaches the pair', async () => {
    const db = makeFakeDb({
      ux_runs: [run('r1', {}, { pages: [{ path: '/account' }, { path: '/literacy' }] })],
      ux_surfaces: [
        surface('r1', 'base', '/account', 8, 'a', { facts: menu(22_036) }),
        surface('r1', 'head', '/account', 8, 'a', { facts: { ...menu(900), text: 'Your account' } }),
        surface('r1', 'base', '/literacy', 5, 'b', { facts: menu(21_558) }),
        surface('r1', 'head', '/literacy', 8, 'c', { facts: { ...menu(900), text: 'Read Thai' } }),
      ],
    })
    const pair = await screenPairFor(db as never, P, FIX, HEAD)
    expect(pair?.map((p) => [p.path, p.base?.unfinished ?? false, p.head?.unfinished ?? false])).toEqual([['/account', true, false], ['/literacy', true, false]])
  })
})

describe('side page keys', () => {
  it('round-trips both sides and ignores any other key', () => {
    expect(sidePageKey('base', '/')).toBe('/__base__')
    expect(sidePageKey('head', '/settings')).toBe('/__head__/settings')
    expect(splitSidePageKey('/__base__')).toEqual({ side: 'base', path: '/' })
    expect(splitSidePageKey('/__head__/a/b')).toEqual({ side: 'head', path: '/a/b' })
    expect(splitSidePageKey('/settings')).toBeNull()
  })
})

describe('screenPairFor', () => {
  it('reads the newest capture of this fix at this exact head and pairs its two sides, with both judgments', async () => {
    const db = makeFakeDb({
      ux_runs: [
        run('r1'),
        // Newer than this fix's own capture, so only the fix and head filters keep them out.
        run('x1', { started_at: '2026-12-04T12:00:00Z' }, { fix_attempt_id: 'fix-2' }),
        run('x2', { started_at: '2026-12-04T12:00:00Z' }, { head_sha: 'b'.repeat(40) }),
        { id: 'w1', project_id: P, kind: 'scorecard', status: 'done', started_at: '2026-12-04T13:00:00Z', current_progress: { kind: 'site_check' } },
      ],
      ux_surfaces: [
        surface('r1', 'base', '/', 8, 'same'),
        surface('r1', 'head', '/', 8, 'same'),
        surface('r1', 'base', '/settings', 7, 'b', { score_confirm: 7 }),
        surface('r1', 'head', '/settings', 5, 'h', { score_confirm: 4 }),
        surface('x1', 'head', '/settings', 1, 'x'),
        surface('x2', 'head', '/settings', 2, 'y'),
        { run_id: 'w1', path: '/settings', score: 9, score_confirm: null, capture_hash: 'w', facts: facts('Settings') },
      ],
    })
    const pair = await screenPairFor(db as never, P, FIX, HEAD)
    expect(pair).toEqual([
      { path: '/', base: { judgments: [8], shotHash: 'same', broken: false, signInNeeded: false, signals: null }, head: { judgments: [8], shotHash: 'same', broken: false, signInNeeded: false, signals: null }, spread: null },
      { path: '/settings', base: { judgments: [7, 7], shotHash: 'b', broken: false, signInNeeded: false, signals: null }, head: { judgments: [5, 4], shotHash: 'h', broken: false, signInNeeded: false, signals: null }, spread: null },
    ])
  })

  it("reads each page's measured signals and its own judge spread from earlier second looks (ADR 0116)", async () => {
    const measured = { ...facts('Settings'), overflowX: false, consoleErrors: 0, axe: { critical: 0, serious: 1, rules: ['color-contrast'] } }
    const db = makeFakeDb({
      ux_runs: [run('r1')],
      ux_surfaces: [
        surface('r1', 'base', '/settings', 7, 'b', { facts: measured, project_id: P, updated_at: '2026-12-04T10:00:00Z' }),
        surface('r1', 'head', '/settings', 5, 'h', { facts: measured, project_id: P, updated_at: '2026-12-04T10:00:00Z' }),
        // An earlier capture of the same page judged 6 then 3: this page swings by 3.
        surface('old', 'head', '/settings', 6, 'o', { score_confirm: 3, project_id: P, updated_at: '2026-12-01T10:00:00Z' }),
        // Another app's swing never counts.
        surface('other', 'head', '/settings', 9, 'z', { score_confirm: 1, project_id: 'p2', updated_at: '2026-12-01T10:00:00Z' }),
      ],
    })
    const pair = await screenPairFor(db as never, P, FIX, HEAD)
    const settings = pair!.find((p) => p.path === '/settings')!
    expect(settings.spread).toBe(3)
    expect(settings.base!.signals).toEqual({ overflowX: false, consoleErrors: 0, axeSerious: 1, axeRules: ['color-contrast'], controls: ['Save'] })
  })

  it('no capture of this head is null; a failed capture and a page a side did not take are not compared', async () => {
    expect(await screenPairFor(makeFakeDb({ ux_runs: [], ux_surfaces: [] }) as never, P, FIX, HEAD)).toBeNull()
    const failed = await screenPairFor(makeFakeDb({ ux_runs: [run('r1', { status: 'failed' })], ux_surfaces: [surface('r1', 'head', '/', 8, 'h')] }) as never, P, FIX, HEAD)
    expect(failed).toEqual([{ path: '/', base: null, head: null }, { path: '/settings', base: null, head: null }])
    const half = await screenPairFor(makeFakeDb({ ux_runs: [run('r1')], ux_surfaces: [surface('r1', 'head', '/', 8, 'h')] }) as never, P, FIX, HEAD)
    expect(half?.map((p) => [p.path, p.base, p.head?.judgments ?? null])).toEqual([
      ['/', null, [8]],
      ['/settings', null, null],
    ])
  })
})
