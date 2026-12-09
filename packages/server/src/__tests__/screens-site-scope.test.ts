/**
 * FILE: screens-site-scope.test.ts
 * PURPOSE: Screens' website check says what it covered, and stops taking
 *          public pages for the app (glot.it, 5 Dec 2026: 20 of 25 tiles were
 *          SEO pages under "Every screen of your app"; /settings redirected
 *          to /account/?tab=preferences; /me showed glot's own not-found page
 *          "You wandered off the path" and was scored). Fixtures are glot's
 *          real cases.
 */

import { describe, expect, it } from 'vitest'
import { codePatternMatcher, codeRouteOfFile, codeRoutesFromFiles } from '../../supabase/functions/_shared/code-routes.ts'
import {
  findLookAlike,
  isBrowserUserAgent,
  lookAlikeNote,
  matchesNotFound,
  newSiteCheckProgress,
  nextSiteCheckStep,
  notFoundFingerprint,
  notFoundProbeUrl,
  rankSitePages,
  readSiteCheckProgress,
  SiteCheckStart,
  siteCheckPageTags,
  siteCheckScopeLabel,
  siteCheckStatus,
  signedOutGuestState,
  trimNotFoundPrint,
  visibleTextHash,
} from '../../supabase/functions/_shared/ux-site-check.ts'

const BASE = 'https://kensaur.us/glot-it'
const SEO = Array.from({ length: 20 }, (_, i) => `${BASE}/learn/how-to-say-hello-in-language-${i}`)
const PUBLIC = [`${BASE}/about`, `${BASE}/pricing`, `${BASE}/blog`, ...SEO]

describe('code routes from the indexed file paths', () => {
  it('reads Next.js app and pages routes, keeps patterns, drops groups, APIs and React component folders', () => {
    expect(codeRouteOfFile('src/app/(app)/words/page.tsx')).toBe('/words')
    expect(codeRouteOfFile('app/me/page.tsx')).toBe('/me')
    expect(codeRouteOfFile('app/page.tsx')).toBe('/')
    expect(codeRouteOfFile('app/words/[id]/page.tsx')).toBe('/words/[id]')
    expect(codeRouteOfFile('app/@modal/settings/page.tsx')).toBe('/settings')
    expect(codeRouteOfFile('app/api/x/route.ts')).toBeNull()
    expect(codeRouteOfFile('apps/admin/src/pages/ScreensPage.tsx', { pagesRouter: true })).toBeNull()
    expect(codeRouteOfFile('pages/index.tsx', { pagesRouter: true })).toBe('/')
    expect(codeRouteOfFile('pages/api/hello.ts', { pagesRouter: true })).toBeNull()
    expect(codeRouteOfFile('pages/blog.tsx')).toBeNull()
    expect(codeRouteOfFile('node_modules/x/app/page.tsx')).toBeNull()
  })

  it("leaves Expo Router's app folder to the phone capture: its screens are not web pages", () => {
    expect(codeRoutesFromFiles(['apps/mobile/app/(tabs)/index.tsx', 'apps/mobile/app/goals.tsx', 'apps/mobile/app/_layout.tsx'])).toEqual([])
  })

  it('uses the pages router only in a Next.js app, and keeps the app with the most pages in a monorepo', () => {
    expect(codeRoutesFromFiles(['pages/_app.tsx', 'pages/settings.tsx'])).toEqual(['/settings'])
    expect(codeRoutesFromFiles(['src/pages/settings.tsx'])).toEqual([])
    const files = ['apps/web/app/page.tsx', 'apps/web/app/words/page.tsx', 'apps/web/app/me/page.tsx', 'apps/docs/app/page.tsx']
    expect(codeRoutesFromFiles(files)).toEqual(['/', '/me', '/words'])
  })

  it('matches pattern routes', () => {
    const re = codePatternMatcher('/glot-it/words/[id]')
    expect(re.test('/glot-it/words/42')).toBe(true)
    expect(re.test('/glot-it/words/42/x')).toBe(false)
    expect(codePatternMatcher('/docs/[...slug]').test('/docs/a/b')).toBe(true)
    expect(codePatternMatcher('/docs/[[...slug]]').test('/docs')).toBe(true)
  })
})

describe("an app's WebView is not a browser visit", () => {
  it('leaves out Android WebView and iOS WKWebView, keeps browsers and social in-app browsers', () => {
    const androidWebView = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36'
    const iosWebView = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
    expect(isBrowserUserAgent(androidWebView)).toBe(false)
    expect(isBrowserUserAgent(iosWebView)).toBe(false)
    expect(isBrowserUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe(true)
    expect(isBrowserUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1')).toBe(true)
    expect(isBrowserUserAgent('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')).toBe(true)
    expect(isBrowserUserAgent(`${iosWebView} [FBAN/FBIOS;FBAV/490.0]`)).toBe(true)
    expect(isBrowserUserAgent(`${androidWebView} Instagram 350.0`)).toBe(true)
  })
})

describe("the app's own pages, not the site map's public pages", () => {
  const codeRoutes = ['/', '/words', '/me', '/settings', '/account', '/learn/[slug]']

  it("takes glot's app pages and leaves its SEO pages out, labelled as the app signed out", () => {
    const r = rankSitePages(BASE, { visits: [{ route: '/glot-it/words', visits: 12 }], links: PUBLIC, codeRoutes, include: 'app' })
    expect(r.scope).toBe('app')
    expect(siteCheckScopeLabel(r.scope)).toBe('Your app, signed out')
    // The SEO template is the app's own code (/learn/[slug]): one tile for all 20.
    expect(r.pages).toEqual([BASE, `${BASE}/words`, `${BASE}/me`, `${BASE}/settings`, `${BASE}/account`, SEO[0]])
    expect(r.kinds.every((k) => k === 'app')).toBe(true)
    expect(r.like[r.like.length - 1]).toBe(20)
    expect(r.pages).not.toContain(`${BASE}/about`)
  })

  it('takes public pages too when asked, and folds more than 3 siblings into one', () => {
    const r = rankSitePages(BASE, { links: PUBLIC, codeRoutes: ['/words'], include: 'app+public' })
    expect(r.scope).toBe('app+public')
    expect(r.pages).toEqual([BASE, `${BASE}/words`, `${BASE}/about`, `${BASE}/pricing`, `${BASE}/blog`, SEO[0]])
    expect(r.kinds).toEqual(['app', 'app', 'public', 'public', 'public', 'public'])
    expect(r.like).toEqual([1, 1, 1, 1, 1, 20])
    expect(r.known).toBe(25)
  })

  it('says "Public pages" when no app page is known, never "your app"', () => {
    const r = rankSitePages(BASE, { links: PUBLIC, include: 'app' })
    expect(r.scope).toBe('public')
    expect(siteCheckScopeLabel(r.scope)).toBe('Public pages')
    expect(r.pages.length).toBeGreaterThan(1)
  })

  it('never folds by a pattern that starts with a parameter', () => {
    const r = rankSitePages(BASE, { links: [`${BASE}/a`, `${BASE}/b`], codeRoutes: ['/[locale]', '/words'], include: 'app+public' })
    expect(r.like.every((n) => n === 1)).toBe(true)
  })

  it('asks for app pages only by default', () => {
    expect(SiteCheckStart.parse({ url: 'https://kensaur.us/glot-it' }).publicPages).toBe(false)
  })
})

describe("the site's own not-found page, by fingerprint", () => {
  const nfText = 'You wandered off the path. The page at /glot-it/__mushi_nf_abc123 is not here. Back to words'
  const print = notFoundFingerprint({ title: 'glot.it', headings: ['You wandered off the path'], text: nfText, path: '/glot-it/__mushi_nf_abc123', shotHash: 'aa11' })

  it('probes one random address under the check address', () => {
    expect(notFoundProbeUrl(`${BASE}/`, 'ab-12!x')).toBe(`${BASE}/__mushi_nf_ab12x`)
  })

  it("catches glot's /me (same text with its own address, or same title and heading), with no wording rule", () => {
    const meText = 'You wandered off the path. The page at /glot-it/me is not here. Back to words'
    expect(visibleTextHash(meText, '/glot-it/me')).toBe(print.textHash)
    expect(matchesNotFound(print, { title: 'glot.it', headings: ['You wandered off the path'], text: meText, path: '/glot-it/me' })).toBe(true)
    expect(matchesNotFound(print, { title: 'glot.it', headings: ['You wandered off the path'], text: 'other words entirely, long enough to hash', path: '/glot-it/me' })).toBe(true)
    expect(matchesNotFound(print, { title: 'x', headings: ['y'], text: 'short', path: '/glot-it/me', shotHash: 'aa11' })).toBe(true)
  })

  it('keeps real pages, and a heading that only repeats the title is not enough', () => {
    expect(matchesNotFound(print, { title: 'glot.it', headings: ['Your words'], text: 'Your words: hola, bonjour, ciao and 40 more today', path: '/glot-it/words', shotHash: 'bb22' })).toBe(false)
    const logo = notFoundFingerprint({ title: 'glot.it', headings: ['glot.it'], text: 'Nothing here at all, sorry about that', path: '/x' })
    expect(matchesNotFound(logo, { title: 'glot.it', headings: ['glot.it'], text: 'Learn words every day with short lessons', path: '/words' })).toBe(false)
    expect(matchesNotFound(null, { text: nfText, path: '/x' })).toBe(false)
  })
})

describe('signed out: a sign-in or guest state', () => {
  it('says so when an app page redirects to sign-in or offers to sign in', () => {
    expect(signedOutGuestState({ requestedPath: '/glot-it/me', finalPath: '/glot-it/login', text: 'Welcome back' })).toBe(true)
    expect(signedOutGuestState({ requestedPath: '/glot-it/words', text: 'Your words. Sign in to keep your progress.' })).toBe(true)
    expect(signedOutGuestState({ requestedPath: '/glot-it/settings', finalPath: '/glot-it/account?tab=preferences', text: 'Preferences. Language: English. Theme: light.' })).toBe(false)
  })
})

describe('look-alike pages fold into one tile', () => {
  const pages = [`${BASE}/`, `${BASE}/settings`, `${BASE}/account?tab=preferences`, `${BASE}/words`]
  it('folds a redirect to a page the check already has, and an identical picture', () => {
    const p = newSiteCheckProgress(pages, 'phone', { kinds: ['app', 'app', 'app', 'app'] })
    p.info[pages[0]!] = { kind: 'app', shot: 's0' }
    p.info[pages[1]!] = { kind: 'app', shot: 's1', final: '/glot-it/account?tab=preferences' }
    expect(findLookAlike(p, pages[2]!, { shot: 's2' })).toEqual({ key: '/glot-it/settings', redirected: false })
    expect(findLookAlike(p, pages[3]!, { shot: 's0' })).toEqual({ key: '/glot-it', redirected: false })
    expect(findLookAlike(p, pages[3]!, { shot: 's9' })).toBeNull()
    expect(lookAlikeNote('/glot-it/account', true)).toMatch(/^Opens \/glot-it\/account/)
  })
})

describe('the progress keeps every new field', () => {
  it('round-trips scope, page info, the not-found print and the look-alike code', () => {
    const p = newSiteCheckProgress([BASE, `${BASE}/settings`, `${BASE}/me`], 'phone', { scope: 'app', kinds: ['app', 'app', 'app'], like: [1, 3, 1], probe: true })
    expect(nextSiteCheckStep(p)).toEqual({ step: 'probe' })
    p.probed = true
    p.nfPrint = { title: 'glot.it', heading: 'You wandered off the path', textHash: 'abcd1234', shotHash: null }
    p.info[`${BASE}/settings`] = { ...p.info[`${BASE}/settings`]!, final: '/glot-it/account?tab=preferences', guest: true, shot: 'ff' }
    p.failed.push({ page: `${BASE}/me`, why: 'Looks the same as /glot-it, so it was not scored again.', code: 'look_alike' })
    const back = readSiteCheckProgress(JSON.parse(JSON.stringify(p)))!
    expect(back).toEqual(p)
    expect(nextSiteCheckStep(back)).toMatchObject({ step: 'capture' })
    expect(siteCheckStatus(back)).toMatchObject({ scope: 'app', scopeLabel: 'Your app, signed out', lookAlike: 1 })
    expect(siteCheckPageTags(back)['/glot-it/settings']).toEqual({ kind: 'app', guest: true, final: '/glot-it/account?tab=preferences', like: 3 })
  })

  it('reads a check from before the probe as already probed, with no scope', () => {
    const old = readSiteCheckProgress({ kind: 'site_check', viewport: 'phone', pages: [BASE], captured: 0 })!
    expect(old).toMatchObject({ probed: true, scope: null, info: {}, nfPrint: null })
    expect(nextSiteCheckStep(old)).toMatchObject({ step: 'capture' })
  })
})

describe('a single-page app whose every page shares its title and header', () => {
  // One static <title> "Shop" and the same first heading "Shop menu" on every page: title and heading alone would mark every page not found.
  const probe = notFoundFingerprint({ title: 'Shop', headings: ['Shop menu'], text: 'Sorry, this page is gone. Go back home and keep shopping.', path: '/shop/__mushi_nf_ab', shotHash: 'nf' })
  const address = notFoundFingerprint({ title: 'Shop', headings: ['Shop menu'], text: 'Our best sellers this week, with free delivery over 50 euros.', path: '/shop', shotHash: 'home' })

  it('takes the address first and alone, then trims what it shares with the not-found page', () => {
    const p = newSiteCheckProgress([`${BASE}/`, `${BASE}/a`, `${BASE}/b`, `${BASE}/c`], 'phone', { probe: true })
    p.probed = true
    p.nfPrint = probe
    expect(nextSiteCheckStep(p)).toEqual({ step: 'capture', pages: [`${BASE}/`] })
    const trimmed = trimNotFoundPrint(probe, address)!
    expect(trimmed.heading).toBe('')
    expect(trimmed.textHash).toBe(probe.textHash)
    const page = { title: 'Shop', headings: ['Shop menu'], text: 'Shoes in every size, sorted by price and colour.', path: '/shop/shoes', shotHash: 'shoes' }
    expect(matchesNotFound(probe, page)).toBe(true)
    expect(matchesNotFound(trimmed, page)).toBe(false)
    expect(matchesNotFound(trimmed, { ...page, text: 'Sorry, this page is gone. Go back home and keep shopping.', path: '/shop/old' })).toBe(true)
  })

  it('drops the fingerprint when the address shares everything with it', () => {
    expect(trimNotFoundPrint(probe, { ...probe })).toBeNull()
  })
})
