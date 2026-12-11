/**
 * FILE: screen-coverage.test.ts
 * PURPOSE: Screens' coverage map (ADR 0137): what an explore run reached,
 *          reconciled against the app's code routes, its sitemap and real
 *          visits, one row per route, with a status that is a reason and never
 *          a new status word. Also the explore take and claim, and the hook's
 *          persona traits.
 */

import { describe, expect, it } from 'vitest'
import {
  coverageRouteKey,
  coverageRunSignedIn,
  coverageSummary,
  isPublicOnly,
  keyMatches,
  parseCoverageUpload,
  reconcileCoverage,
  type CoverageUpload,
} from '../../supabase/functions/_shared/screen-coverage.ts'
import {
  CAPTURE_EXPLORE_TAKE,
  CAPTURE_WEB_TAKE,
  captureTakeFor,
  exploreBudget,
  exploreVisitorRoutes,
  newWebCaptureProgress,
  readWorkerCaptureProgress,
  webCaptureClaimTarget,
} from '../../supabase/functions/_shared/screens-capture-queue.ts'
import { hookPersonaTraits, requestHookAccount, traitsFromPersona } from '../../supabase/functions/_shared/test-account-hook.ts'

const upload = (over: Partial<CoverageUpload> = {}): CoverageUpload => ({
  persona: { id: null, label: 'Alice (owner)' },
  budget: { maxStates: 150, maxDepth: 3, minutes: 15 },
  stoppedBy: null,
  codeRoutes: ['/', '/settings', '/words', '/words/[id]', '/team/[id]', '/admin'],
  sitemap: [],
  routes: [],
  states: [],
  ...over,
})
const route = (path: string, outcome: CoverageUpload['routes'][number]['outcome'], over: Partial<CoverageUpload['routes'][number]> = {}) => ({ path, outcome, origin: 'link' as const, linked: true, finalPath: null, reason: null, ...over })
const byKey = (rows: ReturnType<typeof reconcileCoverage>) => Object.fromEntries(rows.map((r) => [r.route_key, r]))

describe('route keys', () => {
  it('collapse ids and spell every router parameter as :name, without the base path', () => {
    expect(coverageRouteKey('/glot-it/words/123?tab=a', '/glot-it')).toBe('/words/:id')
    expect(coverageRouteKey('/words/[id]')).toBe('/words/:id')
    expect(coverageRouteKey('/learn/[...rest]')).toBe('/learn/:rest')
    expect(coverageRouteKey('/(tabs)/settings/')).toBe('/settings')
    expect(coverageRouteKey('/glot-it', '/glot-it')).toBe('/')
    expect(keyMatches('/learn/:slug', '/learn/thai-tones')).toBe(true)
    expect(keyMatches('/learn/:slug', '/learn/a/b')).toBe(false)
    expect(keyMatches('/docs/:rest', '/docs/a/b')).toBe(true)
  })
})

describe('reconcileCoverage', () => {
  it('gives every status its reason', () => {
    const rows = byKey(
      reconcileCoverage(
        upload({
          sitemap: ['https://x/blog/hello'].map(() => '/glot-it/blog/hello'),
          routes: [
            route('/glot-it/', 'reached', { origin: 'start' }),
            route('/glot-it/settings', 'reached'),
            route('/glot-it/words', 'redirected', { finalPath: '/glot-it/login' }),
            route('/glot-it/admin', 'forbidden'),
            route('/glot-it/words/12', 'not_found'),
            route('/glot-it/blog/hello', 'reached', { origin: 'sitemap', linked: false }),
            route('/glot-it/secret-page', 'reached', { origin: 'link' }),
          ],
          states: [{ path: '/glot-it/settings', surfaceKey: '/glot-it/settings?panel=billing-abc123', label: 'Settings › Billing tab', kind: 'tab', steps: ['Billing'] }],
        }),
        { visitorRoutes: ['/glot-it/team/7'], basePath: '/glot-it' },
      ),
    )
    expect(rows['/']!.status).toBe('reached')
    expect(rows['/settings']!).toMatchObject({ status: 'reached', reached_via: [{ label: 'Settings › Billing tab', kind: 'tab', steps: ['Billing'], surfaceKey: '/glot-it/settings?panel=billing-abc123' }] })
    expect(rows['/words']!).toMatchObject({ status: 'needs_sign_in', final_path: '/glot-it/login' })
    expect(rows['/admin']!.status).toBe('needs_role')
    // /words/12 folds into the code route /words/[id]; the explorer reached it as not found.
    expect(rows['/words/:id']!.status).toBe('not_found')
    // A code route with a parameter and no real visit has nothing to open it with.
    expect(rows['/team/:id']!.status).toBe('not_tried')
    expect(rows['/team/:id']!.sources).toEqual(['code', 'visitor'])
    // In the sitemap, not in the code: a public page, never "your app".
    expect(rows['/blog/hello']!.status).toBe('not_in_code')
    expect(isPublicOnly(rows['/blog/hello']!)).toBe(true)
    // Reached, but neither the code nor the sitemap has it.
    expect(rows['/secret-page']!.status).toBe('orphan')
  })

  it('says a parameter route needs an example value when no visit filled it in', () => {
    const rows = byKey(reconcileCoverage(upload(), { visitorRoutes: [], basePath: null }))
    expect(rows['/team/:id']!.status).toBe('needs_example')
    expect(rows['/settings']!.status).toBe('not_tried')
  })

  it('names the budget that ran out, and a page only opened directly', () => {
    const rows = byKey(reconcileCoverage(upload({ stoppedBy: 'time', routes: [route('/settings', 'reached', { origin: 'code', linked: false })] }), { visitorRoutes: [], basePath: null }))
    expect(rows['/words']!.reason).toBe('The time budget ran out first.')
    expect(rows['/settings']!.reason).toMatch(/Only opened directly/)
  })

  it('keeps the best outcome when one route was tried twice, and counts pages like it', () => {
    const rows = byKey(reconcileCoverage(upload({ routes: [route('/words/1', 'error'), route('/words/2', 'reached'), route('/words/3', 'same_as_another')] }), { visitorRoutes: [], basePath: null }))
    expect(rows['/words/:id']!.status).toBe('reached')
    expect(rows['/words/:id']!.reason).toBe('3 pages like this.')
  })

  it('reads no code map as unknown: nothing becomes orphan or not in code', () => {
    const rows = byKey(reconcileCoverage(upload({ codeRoutes: [], routes: [route('/x', 'reached')] }), { visitorRoutes: [], basePath: null }))
    expect(rows['/x']!.status).toBe('reached')
  })
})

describe('coverageSummary', () => {
  it('counts app routes apart from public pages, as the console line says it', () => {
    const rows = reconcileCoverage(
      upload({ sitemap: ['/blog/a', '/blog/b'], routes: [route('/', 'reached'), route('/settings', 'reached'), route('/admin', 'forbidden'), route('/blog/a', 'reached')] }),
      { visitorRoutes: ['/team/9'], basePath: null },
    )
    const s = coverageSummary(rows, 'Alice (owner)')
    expect(s.publicPages).toBe(2)
    expect(s.line).toBe('2 of 6 app routes reached as Alice (owner) · 1 needs a role · 1 needs an example value · 2 not tried · 2 public pages')
  })
})

describe('parseCoverageUpload', () => {
  const file = { version: 1, persona: null, budget: { maxStates: 1, maxDepth: 1, minutes: 1 }, stoppedBy: null, codeRoutes: ['/a'], sitemap: [], routes: [{ path: '/a', outcome: 'reached', origin: 'start', linked: true }], states: [{ path: '/a', surfaceKey: null, label: 'A', kind: 'page', steps: [] }] }

  it('takes a version 1 file and drops paths that are not paths', () => {
    const r = parseCoverageUpload({ ...file, codeRoutes: ['/a', 'javascript:x', '/a'] })
    expect(r.ok && r.value.codeRoutes).toEqual(['/a'])
  })

  it('refuses another version, a bad outcome or kind, and too many routes', () => {
    expect(parseCoverageUpload({ ...file, version: 2 }).ok).toBe(false)
    expect(parseCoverageUpload({ ...file, routes: [{ ...file.routes[0], outcome: 'great' }] })).toEqual({ ok: false, message: 'coverage.routes[0] is malformed.' })
    expect(parseCoverageUpload({ ...file, states: [{ ...file.states[0], kind: 'popover' }] }).ok).toBe(false)
    expect(parseCoverageUpload({ ...file, routes: Array.from({ length: 601 }, () => file.routes[0]) }).ok).toBe(false)
  })
})

describe('the explore take and claim', () => {
  const pages = [{ key: '/', path: null, label: 'Start page' }]
  const plain = () => newWebCaptureProgress({ pages, url: 'https://app.example.com/', viewport: { width: 1440, height: 900 }, hostname: 'k' })
  const explore = () =>
    newWebCaptureProgress({
      pages,
      url: 'https://app.example.com/',
      viewport: { width: 1440, height: 900 },
      hostname: 'k',
      explore: { budget: exploreBudget({}), persona: { id: '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f', label: 'Alice', locale: 'ja-JP' }, visitorRoutes: ['/me'] },
    })

  it('offers an explore run only to a daemon that takes screens_explore; screens_web keeps its meaning', () => {
    expect(captureTakeFor(readWorkerCaptureProgress(JSON.parse(JSON.stringify(plain())))!)).toBe(CAPTURE_WEB_TAKE)
    expect(captureTakeFor(readWorkerCaptureProgress(JSON.parse(JSON.stringify(explore())))!)).toBe(CAPTURE_EXPLORE_TAKE)
  })

  it('carries the budget, persona and visited routes to the claim, and a plain claim exactly as before', () => {
    const t = webCaptureClaimTarget({ local_run_id: '20261209-101500-ab12' }, readWorkerCaptureProgress(JSON.parse(JSON.stringify(explore())))!, null)
    expect(t).toMatchObject({ mode: 'explore', explore: { budget: { maxStates: 150, maxDepth: 3, minutes: 15 }, persona: { label: 'Alice', locale: 'ja-JP' }, visitorRoutes: ['/me'], allowRead: [], dontClick: [] } })
    const p = webCaptureClaimTarget({ local_run_id: '20261209-101500-ab12' }, readWorkerCaptureProgress(JSON.parse(JSON.stringify(plain())))!, null)
    expect(p).not.toHaveProperty('mode')
    expect(p).not.toHaveProperty('explore')
  })

  it('keeps a budget inside its limits and visited routes plain', () => {
    expect(exploreBudget({ maxStates: 999, maxDepth: 2, minutes: 0 })).toEqual({ maxStates: 150, maxDepth: 2, minutes: 15 })
    expect(exploreVisitorRoutes([{ route: '/glot-it/me', visits: 3 }, { route: '/glot-it/words/[id]', visits: 9 }, { route: '/glot-it/words', visits: 5 }], { webBasePath: '/glot-it' })).toEqual(['/words', '/me'])
    // current_progress has a 16 KB CHECK: long routes stop the list early, never the queue.
    const long = Array.from({ length: 100 }, (_, i) => ({ route: `/${String(i).padStart(3, '0')}${'x'.repeat(290)}`, visits: 1 }))
    const kept = exploreVisitorRoutes(long)
    expect(kept.length).toBeLessThan(25)
    expect(kept.join('').length).toBeLessThanOrEqual(6000)
  })
})

describe('the hook persona traits', () => {
  it('sends only plain traits, and only when there are some', async () => {
    expect(traitsFromPersona({ expertise: 'new' })).toEqual({ state: 'new' })
    expect(traitsFromPersona({ expertise: 'power' })).toEqual({ state: 'returning' })
    expect(hookPersonaTraits({ role: 'owner', plan: 'Pro plan', state: 'vip', extra: 1 })).toEqual({ role: 'owner', plan: 'Pro plan' })
    expect(hookPersonaTraits({ role: '<script>' })).toBeNull()
    const bodies: string[] = []
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      bodies.push(String(init.body))
      return new Response(JSON.stringify({ email: 'a@b.co', password: 'a-long-password-123' }), { status: 200 })
    }) as unknown as typeof fetch
    const input = { projectId: 'p', runId: 'r', visitor: 1, expiresAt: '2026-12-10T00:00:00Z' }
    await requestHookAccount('https://hooks.example.com/mushi', 'mtah_secret', { ...input, persona: { name: 'Alice', locale: 'en-US', traits: { state: 'returning' } } }, { fetchImpl, resolver: null })
    await requestHookAccount('https://hooks.example.com/mushi', 'mtah_secret', { ...input, persona: { name: 'Alice', locale: 'en-US' } }, { fetchImpl, resolver: null })
    expect(JSON.parse(bodies[0]!).persona).toEqual({ name: 'Alice', locale: 'en-US', traits: { state: 'returning' } })
    expect(JSON.parse(bodies[1]!).persona).toEqual({ name: 'Alice', locale: 'en-US' })
  })
})

describe('review r8 follow-up: a run that did not record its sign-in', () => {
  it('is unknown (null), never signed out', () => {
    expect(coverageRunSignedIn(true)).toBe(true)
    expect(coverageRunSignedIn(false)).toBe(false)
    expect(coverageRunSignedIn(null)).toBeNull()
    expect(coverageRunSignedIn(undefined)).toBeNull()
  })
})
