/**
 * FILE: ux-site-check.test.ts
 * PURPOSE: Screens' "Check my site": which pages a check takes (same origin,
 *          at most 25, never sign-out or delete links), the facts a scrape
 *          gives, the job's next step and lease, and the route: only the
 *          project's own address, never for viewers, a Firecrawl key needed,
 *          the budget reserved before the run exists, and a capture step that
 *          copies the screenshot into the bucket at once.
 *
 *          The 2026-12-01 live walk: a check that stopped when the page was
 *          left (the server's own loop, the minute tick, cancel), screens
 *          photographed before they loaded (the wait, the retry, "did not
 *          finish loading"), joined words in the read text ("HomeAbout"),
 *          the most-visited pages left out, and "version not recorded".
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  allowedSiteUrl,
  canStartStep,
  captureReadiness,
  htmlVisibleText,
  markdownText,
  newSiteCheckProgress,
  nextSiteCheckStep,
  rankSitePages,
  isRoutePattern,
  isBrowserUserAgent,
  browserPageVisits,
  readSiteCheckProgress,
  SITE_CHECK_DRIVE_MS,
  SITE_CHECK_NOT_LOADED_NOTE,
  SITE_CHECK_SHEET_NOTE,
  keysInsteadOfWords,
  messageKeysShown,
  onlySmallBusyWidgets,
  siteCheckFacts,
  siteCheckLeased,
  siteNotFound,
  SITE_CHECK_NOT_FOUND_NOTE,
  siteCheckStale,
  siteCheckStatus,
  siteCheckVersionLabel,
  sitePages,
  SiteCheckStart,
  siteVersionFromPage,
  versionFromReports,
  versionFromText,
} from '../../supabase/functions/_shared/ux-site-check.ts'

const P = '1a000000-0000-4000-8000-000000000000'

describe('the pages a check takes', () => {
  it('takes the address first, then same-origin pages once each, never sign-out, delete, APIs or files', () => {
    const pages = sitePages('https://app.example.com/', [
      'https://app.example.com/pricing',
      'https://app.example.com/pricing?utm_source=x',
      'https://app.example.com/settings?tab=billing',
      'https://other.example.com/x',
      'https://app.example.com/logout',
      'https://app.example.com/auth/callback?code=1',
      'https://app.example.com/account/delete',
      'https://app.example.com/api/health',
      'https://app.example.com/logo.png',
      '/about#team',
    ])
    expect(pages).toEqual(['https://app.example.com/', 'https://app.example.com/pricing', 'https://app.example.com/settings?tab=billing', 'https://app.example.com/about'])
  })

  it('stops at 25 pages', () => {
    const links = Array.from({ length: 40 }, (_, i) => `https://a.example/p${i}`)
    expect(sitePages('https://a.example/', links)).toHaveLength(25)
  })

  it("checks only the project's own address", () => {
    expect(allowedSiteUrl('https://www.app.example.com/x', ['https://app.example.com', null])).toBe(true)
    expect(allowedSiteUrl('https://evil.example', ['https://app.example.com'])).toBe(false)
    expect(allowedSiteUrl('https://app.example.com', [null, undefined])).toBe(false)
    expect(SiteCheckStart.safeParse({ url: 'ftp://x.example' }).success).toBe(false)
    expect(SiteCheckStart.parse({ url: 'https://x.example' }).viewport).toBe('phone')
  })

  it('never takes sign-in details: the website check opens pages signed out (ADR 0110)', () => {
    const inAddress = SiteCheckStart.safeParse({ url: 'https://owner:secret@x.example/app' })
    expect(inAddress.success).toBe(false)
    expect(JSON.stringify(inAddress.error?.issues)).toContain('Check signed-in pages')
    expect(SiteCheckStart.safeParse({ url: 'https://owner@x.example' }).success).toBe(false)
    for (const extra of [{ account: { email: 'a@x.example', password: 'p' } }, { password: 'p' }, { cookies: 'sid=1' }, { headers: { Authorization: 'Bearer t' } }]) {
      expect(SiteCheckStart.safeParse({ url: 'https://x.example', ...extra }).success).toBe(false)
    }
  })
})

describe('the facts a scrape gives', () => {
  it('reads the title, headings, text and link labels, and marks what it cannot measure as not measured', () => {
    const f = siteCheckFacts(
      { url: 'https://app.example.com/pricing?tab=team', title: 'Pricing · Example', markdown: '# Plans\n\nPick one. [Start free](https://app.example.com/signup)\n\n## Team\n![logo](x.png)' },
      { width: 412, height: 915 },
    )
    expect(f).toMatchObject({ key: '/pricing?tab=team', path: '/pricing?tab=team', label: 'Plans', title: 'Pricing · Example', headings: ['Plans', 'Team'], controls: ['Start free'], settleMs: null, axe: null, viewport: { width: 412, height: 915 } })
    expect(f.text).toContain('Pick one. Start free')
    expect(f.text).not.toContain('logo')
  })

  it('keeps a word space between neighbouring links and images in the markdown ("HomeAbout" was filed as a bug)', () => {
    expect(markdownText('[Home](/)[About](/about)![x](a.png)[Blog](/blog)')).toBe('Home About Blog')
    expect(markdownText('Read [the guide](/g).')).toBe('Read the guide.')
  })

  it('reads the HTML with a separator at every element boundary: per-word spans keep their spaces', () => {
    const html = '<html><head><title>T</title><style>.a{}</style></head><body><nav><a href="/">Home</a><a href="/about">About</a></nav><p><span>The</span><span>quick</span><span>fox</span>&nbsp;&amp;&#32;more.</p><script>var x = "hidden"</script></body></html>'
    expect(htmlVisibleText(html)).toBe('Home About The quick fox & more.')
    const f = siteCheckFacts({ url: 'https://app.example.com/read', markdown: '[Home](/)[About](/about)\n\nThequickfox', html }, { width: 412, height: 915 })
    expect(f.text).toBe('Home About The quick fox & more.')
    // Too little HTML text (a bare shell): the markdown's text is used.
    expect(siteCheckFacts({ url: 'https://app.example.com/', markdown: 'Plenty of words read from the markdown here', html: '<body><div id="root"></div></body>' }, { width: 1, height: 1 }).text).toBe('Plenty of words read from the markdown here')
  })
})

describe('did the page finish loading', () => {
  const words = 'Article twelve. A short story about a quick brown fox that jumps over the lazy dog, twice.'
  it('a loaded page is ready', () => {
    expect(captureReadiness({ text: words, html: `<body><main><p>${words}</p></main></body>` })).toEqual({ ready: true, reasons: [] })
  })
  it('placeholders, a busy page, a loading message or almost no text is not ready', () => {
    const skel = '<body><div class="skeleton h-4"></div><div class="animate-pulse"></div><div class="x skeleton"></div><p>Menu</p></body>'
    expect(captureReadiness({ text: `Menu ${words}`, html: skel }).reasons).toEqual(['Placeholder blocks were still showing.'])
    expect(captureReadiness({ text: words, html: '<body><main aria-busy="true"></main></body>' }).ready).toBe(false)
    expect(captureReadiness({ text: 'Example Reader app Loading…' }).reasons).toEqual(['Only a loading message was showing.'])
    expect(captureReadiness({ text: '読み込み中 メニュー ホーム 設定 その他の項目' }).ready).toBe(false)
    expect(captureReadiness({ text: 'Home' }).reasons).toEqual(['Almost no text had appeared.'])
    // A long page that mentions loading somewhere is still a loaded page.
    expect(captureReadiness({ text: `${words} ${words} ${words} Loading times are fast. ${words}` }).ready).toBe(true)
  })

  describe('a small control busy for good is not the page loading (glot.it, live check 2026-12-09: 17 of 25 pages dropped)', () => {
    // The header's streak and level chips stay aria-busy with "–" for a monitor visitor (no session, so no stats).
    const icon = `<svg viewBox="0 0 24 24" aria-hidden="true">${'<path d="M4 13h8v6h2v2h-2v2h-2v-8H2v-4h2v2Z"></path>'.repeat(150)}</svg>`
    const chip = (label: string) =>
      `<a role="button" class="group flex items-center" aria-label="Loading" aria-haspopup="dialog" aria-busy="true" href="https://kensaur.us/glot-it/account/?tab=stats"><span class="flex items-center gap-[4px] px-frame">${icon}<span class="tabular-nums font-extrabold">${label}</span></span></a>`
    const header = `<header><p>glot.it</p><p>Learn Thai with AI, music, and conversation.</p><button>Sign In</button>${chip('–')}${chip('Lv –')}</header>`
    const alphabet = 'Alphabet Learn · Alphabet Thai script Hear each letter, learn its class, and practice writing it. Practice 0/77 Now read syllables. Consonants are grouped by class: middle, high and low, and the class sets the tone of every syllable you read.'
    const page = (main: string) => `<body>${header}<main id="main-content">${main}</main></body>`
    const text = (main: string) => htmlVisibleText(page(main))

    it('substantial text and busy header chips: ready', () => {
      const html = page(`<h1>Alphabet</h1><p>${alphabet}</p><p>${words}</p>`)
      expect(onlySmallBusyWidgets(html)).toBe(true)
      expect(captureReadiness({ text: text(`<h1>Alphabet</h1><p>${alphabet}</p><p>${words}</p>`), html })).toEqual({ ready: true, reasons: [] })
    })

    it('a busy meter inside main, with real text around it: ready', () => {
      const main = `<h1>Home</h1><div role="group"><span role="img" aria-label="Current streak" aria-busy="true">–</span></div><p>${alphabet}</p><p>${words}</p>`
      expect(captureReadiness({ text: text(main), html: page(main) }).ready).toBe(true)
    })

    it('really loading stays not ready', () => {
      const busy = 'The page said it was still loading.'
      const long = `${alphabet} ${words}`
      // A busy region: main, an empty root div, a section with a heading, whatever the text elsewhere.
      expect(captureReadiness({ text: long, html: `<body>${header}<main aria-busy="true"></main></body>` }).reasons).toContain(busy)
      expect(captureReadiness({ text: long, html: `<body>${header}<div id="root" aria-busy="true"></div></body>` }).reasons).toContain(busy)
      expect(captureReadiness({ text: long, html: `<body>${header}<main><section aria-busy="true"><h2>Lessons</h2><p>Soon</p></section></main></body>` }).reasons).toContain(busy)
      // A busy control holding a lot of text, or one that never closes within the scan.
      expect(captureReadiness({ text: long, html: page(`<p>${long}</p><a aria-busy="true" href="/x">${long}</a>`) }).reasons).toContain(busy)
      expect(captureReadiness({ text: long, html: `<body>${header}<main><a aria-busy="true" href="/x"><span>Lv –</span>${' '.repeat(25_000)}</a><p>${long}</p></main></body>` }).reasons).toContain(busy)
      // Busy chips on a page with little text: the content has not arrived.
      expect(captureReadiness({ text: 'glot.it Learn Thai Sign In – Lv – Skip to main content Alphabet', html: page('<h1>Alphabet</h1>') }).reasons).toContain(busy)
      expect(onlySmallBusyWidgets('<body><p>Nothing busy</p></body>')).toBe(false)
    })
  })

  it('text keys where the words should be: the translations had not loaded (W3, Wealth Divergence 4 then 7)', () => {
    const keys = 'Skip to content Wealth Divergence (r > g) 1 lessonStepStory 2 lessonStepPredict 3 lessonStepPlay 4 lessonStepMeaning lessonStepOf categories.economics · difficulty.beginner · lessonMinutes shareModel storyScene Two children born on the same day.'
    expect(messageKeysShown(keys)).toEqual(expect.arrayContaining(['lessonStepStory', 'categories.economics']))
    expect(captureReadiness({ text: keys }).reasons).toEqual(['Text keys were showing instead of words: the translations had not loaded.'])
    // The same page once loaded, a product name, a web address, and a long developer page naming a few functions are fine.
    expect(captureReadiness({ text: 'Skip to content Wealth Divergence (r > g) 1 Story 2 Predict 3 Play 4 Meaning Step 1 of 4 Story Economics · Beginner · ~3 min' }).ready).toBe(true)
    expect(keysInsteadOfWords(`${words} Read it on your iPhone at example.com today.`)).toBe(false)
    expect(keysInsteadOfWords(`${words.repeat(30)} Call useState, useEffect and getElementById.`)).toBe(false)
  })
})

describe('the most visited pages first', () => {
  it('takes the address, then pages by visits (with or without the base path), then the site map, and counts every known page', () => {
    const r = rankSitePages(
      'https://example.com/app',
      {
        visits: [
          { route: '/ja/page-12', visits: 40 },
          { route: '/app/en/start', visits: 25 },
          { route: '/app/ja/page-12', visits: 5 },
          { route: '/users/:id', visits: 99 },
          { route: '/logout', visits: 50 },
        ],
        links: ['https://example.com/app/about', 'https://example.com/app/en/start', 'https://example.com/other-app/x'],
      },
      3,
    )
    expect(r.pages).toEqual(['https://example.com/app', 'https://example.com/app/ja/page-12', 'https://example.com/app/en/start'])
    expect(r.known).toBe(4)
    expect(sitePages('https://example.com/app', ['https://example.com/app/about'])).toEqual(['https://example.com/app', 'https://example.com/app/about'])
  })
})

describe('route patterns and app screens are not web pages', () => {
  it('drops :id, [id], [...slug] and (group) routes, keeps plain ones', () => {
    for (const r of ['/users/:id', '/transaction/[id]', '/blog/[...slug]', '/(tabs)', '/(tabs)/plan', '/(app)/x']) expect(isRoutePattern(r)).toBe(true)
    for (const r of ['/goals', '/ja/page-12', '/pricing?plan=pro', '/help(old)']) expect(isRoutePattern(r)).toBe(false)
    const r = rankSitePages('https://example.com/app', { visits: [{ route: '/(tabs)/plan', visits: 9 }, { route: '/transaction/[id]', visits: 8 }] })
    expect(r.pages).toEqual(['https://example.com/app'])
  })

  it('counts visits from browser sessions only', () => {
    expect(isBrowserUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true)
    for (const ua of ['okhttp/4.12.0', 'yen-yen/1.22 CFNetwork/1568 Darwin/24.0', 'Dart/3.5 (dart:io)', '', null]) expect(isBrowserUserAgent(ua)).toBe(false)
    const out = browserPageVisits(
      [
        { route: '/help', session_id: 'w' },
        { route: '/help', session_id: 'w' },
        { route: '/goals', session_id: 'n' },
        { route: '/x', session_id: null },
        { route: null, session_id: 'w' },
      ],
      [
        { session_id: 'w', user_agent: 'Mozilla/5.0 (X11)' },
        { session_id: 'n', user_agent: 'okhttp/4.12.0' },
      ],
    )
    expect(out).toEqual({ visits: [{ route: '/help', visits: 2 }], leftOut: 2 })
  })
})

describe('which version the site shows', () => {
  it('reads a meta version or a build id from the page, a version.txt line, else the highest version in reports', () => {
    expect(siteVersionFromPage({ metadata: { version: '3.18.0' } })).toEqual({ appVersion: '3.18.0', buildNumber: null })
    expect(siteVersionFromPage({ html: '<head><meta content="2.1.0" name="app-version"></head><script>{"buildId":"abc123XYZ"}</script>' })).toEqual({ appVersion: '2.1.0', buildNumber: 'abc123XYZ' })
    expect(siteVersionFromPage({ metadata: { title: 'x' }, html: '<p>no version</p>' })).toBeNull()
    expect(versionFromText('1.4.2\nbuilt today')).toBe('1.4.2')
    expect(versionFromText('<!doctype html>')).toBeNull()
    expect(versionFromReports([{ app_version: '3.9.0' }, { app_version: '3.18.0+29934175' }, { sentry_release: 'site@3.17.1' }])).toBe('3.18.0+29934175')
    expect(versionFromReports([])).toBeNull()
    expect(siteCheckVersionLabel({ appVersion: '3.18.0+29934175', buildNumber: null, from: 'reports' })).toBe('3.18.0+29934175 (from reports)')
    expect(siteCheckVersionLabel({ appVersion: '2.1.0', buildNumber: 'abc', from: 'site' })).toBe('2.1.0 (abc)')
  })
})

describe('the job', () => {
  const pages = ['https://a.example/', 'https://a.example/b', 'https://a.example/c', 'https://a.example/d']
  it('captures in batches of three, then scores, then groups, then is done', () => {
    const p = newSiteCheckProgress(pages, 'phone')
    expect(nextSiteCheckStep(p)).toEqual({ step: 'capture', pages: pages.slice(0, 3) })
    expect(nextSiteCheckStep({ ...p, captured: 3 })).toEqual({ step: 'capture', pages: pages.slice(3) })
    expect(nextSiteCheckStep({ ...p, captured: 4 }).step).toBe('score')
    // A page that failed to capture is not waited for.
    expect(nextSiteCheckStep({ ...p, captured: 4, scored: ['/', '/b', '/c'], failed: [{ page: 'https://a.example/d', why: 'x' }] }).step).toBe('group')
    expect(nextSiteCheckStep({ ...p, captured: 4, grouped: true }).step).toBe('done')
  })

  it('keeps the full address, the known pages, the version and which pages never loaded', () => {
    const p = readSiteCheckProgress({
      ...newSiteCheckProgress(pages, 'phone', { address: 'https://a.example/app', known: 44, version: { appVersion: '1.2.0', buildNumber: null, from: 'reports' } }),
      failed: [{ page: 'https://a.example/b', why: SITE_CHECK_NOT_LOADED_NOTE, code: 'not_loaded' }, { page: 'https://a.example/c', why: 'x', code: 'bogus' }],
    })!
    expect(siteCheckStatus(p)).toMatchObject({ total: 4, known: 44, address: 'https://a.example/app', notLoaded: 1, version: { appVersion: '1.2.0', from: 'reports' } })
    expect(p.failed[1]).toEqual({ page: 'https://a.example/c', why: 'x' })
    expect(canStartStep(0, SITE_CHECK_DRIVE_MS - 1)).toBe(true)
    expect(canStartStep(0, SITE_CHECK_DRIVE_MS)).toBe(false)
    expect(siteCheckStale('2026-11-30T06:00:00Z', new Date('2026-11-30T09:30:00Z'))).toBe(true)
    expect(siteCheckStale('2026-11-30T08:00:00Z', new Date('2026-11-30T09:30:00Z'))).toBe(false)
  })

  it('reads back only a site check, and honours a live lease', () => {
    expect(readSiteCheckProgress({ phase: 'x' })).toBeNull()
    const p = readSiteCheckProgress({ ...newSiteCheckProgress(pages, 'desktop'), leaseUntil: '2026-11-30T10:02:00Z' })!
    expect(siteCheckLeased(p, new Date('2026-11-30T10:01:00Z'))).toBe(true)
    expect(siteCheckLeased(p, new Date('2026-11-30T10:03:00Z'))).toBe(false)
  })
})

// ── The route ───────────────────────────────────────────────────────────────

type Scrape = { markdown: string; title?: string; screenshot?: string; html?: string; metadata?: Record<string, unknown>; captureGuard?: { openBefore: boolean; openAtShot: boolean; showsAtShot: boolean } | null; finalUrl?: string }
const state = vi.hoisted(() => ({
  db: null as unknown,
  role: 'admin' as string,
  firecrawl: true,
  links: [] as string[],
  scrape: null as null | Scrape,
  /** A scrape per wait ('normal' then 'long'), when a test needs the retry. */
  scrapeByWait: null as null | Record<string, Scrape>,
  /** A scrape per page path ('nf' for the not-found probe), when a test needs pages to differ. */
  scrapeByPath: null as null | Record<string, Scrape>,
  waits: [] as string[],
  internalOk: true,
  selfHosted: false,
  /** Every Firecrawl screenshot throws this (FIRECRAWL_NO_CREDITS, FIRECRAWL_AUTH_FAILED). */
  shotError: null as string | null,
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  requireServiceRoleAuth: () => (state.internalOk ? null : new Response(JSON.stringify({ ok: false }), { status: 401 })),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({
  resolveFirecrawl: async () => (state.firecrawl ? { key: 'k', source: 'env', provider: { kind: state.selfHosted ? 'firecrawl_compatible' : 'firecrawl', baseUrl: 'https://api.firecrawl.dev' } } : null),
  firecrawlMapOwnSite: async () => state.links,
  firecrawlScreenshotOwnSite: async (_db: unknown, _p: string, url: string, _site: string, shot: { wait?: string }) => {
    if (state.shotError) throw new Error(state.shotError)
    const wait = shot.wait ?? 'normal'
    state.waits.push(wait)
    const path = new URL(url).pathname
    const s = state.scrapeByPath?.[path.includes('__mushi_nf_') ? 'nf' : path] ?? state.scrapeByWait?.[wait] ?? state.scrape
    return { url, markdown: s?.markdown ?? '# Home', title: s?.title, screenshot: s?.screenshot, html: s?.html, metadata: s?.metadata, captureGuard: s?.captureGuard ?? null, finalUrl: s?.finalUrl }
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: state.role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-site-check.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-site-check.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown>

function setup(opts: { budgetFull?: boolean; runs?: Array<Record<string, unknown>>; tables?: Record<string, Array<Record<string, unknown>>>; deps?: Record<string, unknown> } = {}) {
  const uploads: string[] = []
  const db = makeFakeDb(
    {
      project_settings: [{ project_id: P, crawler_base_url: 'https://app.example.com', synthetic_monitor_target_url: null }],
      projects: [{ id: P, name: 'Shop' }],
      ux_runs: opts.runs ?? [],
      ux_surfaces: [],
      session_page_views: [],
      end_user_sessions: [],
      reports: [],
      ...(opts.tables ?? {}),
    },
    { autoId: true, rpc: (fn) => (fn === 'reserve_llm_run_budget' ? [opts.budgetFull ? { ok: false, reservation_id: null, held_elsewhere_usd: 1 } : { ok: true, reservation_id: 'r', held_elsewhere_usd: 0 }] : fn === 'release_llm_run_reservation' ? 0 : null) },
  ) as FakeDb
  ;(db as unknown as Record<string, unknown>).storage = { from: () => ({ upload: async (path: string) => (uploads.push(path), { error: null }) }) }
  state.db = db
  const handlers = new Map<string, Handler>()
  const reg = (m: string) => (p: string, ...h: Handler[]) => handlers.set(`${m} ${p}`, h[h.length - 1]!)
  routes.registerUxSiteCheckRoutes({ get: reg('GET'), post: reg('POST'), request: async () => new Response(JSON.stringify({ ok: true, data: {} })) } as never, {
    versionTxt: async () => null,
    background: () => null,
    ...(opts.deps ?? {}),
  } as never)
  const call = async (key: string, b: unknown = {}, params: Record<string, string> = {}) => {
    const vars: Record<string, unknown> = { userId: 'u1' }
    const c = { req: { json: async () => b, param: (k: string) => ({ pid: P, ...params })[k], header: () => undefined, path: `/api-loop/v1/admin/projects/${P}/ux-site-check`, raw: new Request('https://x.test/') }, get: (k: string) => vars[k], json: (x: unknown, status = 200) => ({ body: x, status }) }
    return (await handlers.get(key)!(c)) as Res
  }
  return { db, call, uploads }
}

beforeEach(() => {
  state.role = 'admin'
  state.firecrawl = true
  state.links = ['https://app.example.com/pricing']
  state.scrape = null
  state.scrapeByWait = null
  state.scrapeByPath = null
  state.waits = []
  state.internalOk = true
  state.selfHosted = false
  state.shotError = null
})

describe('POST …/ux-site-check', () => {
  it('opens a web run on the address the project set, with its pages, after reserving the budget', async () => {
    const { db, call } = setup()
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })
    expect(r.status).toBe(201)
    expect(r.body.data).toMatchObject({ pages: 2 })
    expect(db.tables.ux_runs![0]).toMatchObject({ kind: 'scorecard', platform: 'web', status: 'running', env_url: 'https://app.example.com/', current_progress: { kind: 'site_check', captured: 0, viewport: 'phone' } })
    expect(db.rpcCalls.some((c) => c.fn === 'reserve_llm_run_budget')).toBe(true)
  })

  it('takes the most visited pages first, says how many it knew, and records the version from reports when the site does not say', async () => {
    const ts = new Date().toISOString()
    const { db, call } = setup({
      tables: {
        session_page_views: [
          { project_id: P, session_id: 'w1', route: '/help', ts },
          { project_id: P, session_id: 'w1', route: '/help', ts },
          { project_id: P, session_id: 'w2', route: '/blog', ts },
        ],
        end_user_sessions: [
          { project_id: P, session_id: 'w1', user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', last_seen_at: ts },
          { project_id: P, session_id: 'w2', user_agent: 'Mozilla/5.0 (X11; Linux x86_64)', last_seen_at: ts },
        ],
        reports: [{ project_id: P, created_at: ts, app_version: '3.18.0+29934175', sentry_release: null }],
      },
    })
    state.links = ['https://app.example.com/pricing', 'https://app.example.com/blog']
    // Public pages too (asked for): the site map's /pricing comes after the app's own pages.
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/', publicPages: true })
    expect(r.status).toBe(201)
    expect(r.body.data).toMatchObject({ pages: 4, known: 4, address: 'https://app.example.com/', version: { appVersion: '3.18.0+29934175', from: 'reports' }, scope: 'app+public', scopeLabel: 'Your app and public pages, signed out' })
    const row = db.tables.ux_runs![0]!
    expect(row.app_version).toBe('3.18.0+29934175')
    expect((row.current_progress as { pages: string[] }).pages).toEqual(['https://app.example.com/', 'https://app.example.com/help', 'https://app.example.com/blog', 'https://app.example.com/pricing'])
    expect(row.current_progress).toMatchObject({ address: 'https://app.example.com/', known: 4, scope: 'app+public', probed: false, info: { 'https://app.example.com/pricing': { kind: 'public' }, 'https://app.example.com/help': { kind: 'app' } } })
  })

  it("leaves out a mobile app's screens: on the web address they are 404 pages (2026-12-04)", async () => {
    const ts = new Date().toISOString()
    const { db, call } = setup({
      tables: {
        session_page_views: [
          { project_id: P, session_id: 'n1', route: '/(tabs)/transactions', ts },
          { project_id: P, session_id: 'n1', route: '/goals', ts },
          { project_id: P, session_id: 'n1', route: '/settings/data', ts },
          { project_id: P, session_id: 'w1', route: '/help', ts },
        ],
        end_user_sessions: [
          { project_id: P, session_id: 'n1', user_agent: 'okhttp/4.12.0', last_seen_at: ts },
          { project_id: P, session_id: 'w1', user_agent: 'Mozilla/5.0 (Linux; Android 15)', last_seen_at: ts },
        ],
      },
    })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/', publicPages: true })
    expect(r.status).toBe(201)
    expect((db.tables.ux_runs![0]!.current_progress as { pages: string[] }).pages).toEqual([
      'https://app.example.com/',
      'https://app.example.com/help',
      'https://app.example.com/pricing',
    ])
  })

  it('starts the server loop at once on the edge runtime', async () => {
    const loops: Array<Promise<unknown>> = []
    const { call } = setup({ deps: { background: () => (p: Promise<unknown>) => loops.push(p.catch(() => undefined)), ownAs: () => async () => ({ ok: true, data: {} }) } })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })
    expect(r.status).toBe(201)
    expect(loops).toHaveLength(1)
    await Promise.all(loops)
  })

  it("refuses another site, a viewer, no Firecrawl key, and a full budget, without opening a run", async () => {
    const { db, call } = setup()
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://evil.example/' })).body.error?.code).toBe('SITE_NOT_SET_UP')
    state.role = 'viewer'
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(403)
    state.role = 'admin'
    state.firecrawl = false
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(409)
    expect(db.tables.ux_runs).toHaveLength(0)
    state.firecrawl = true
    const full = setup({ budgetFull: true })
    expect((await full.call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })).status).toBe(402)
    expect(full.db.tables.ux_runs).toHaveLength(0)
  })
})

describe('POST …/ux-site-check/:runId/advance', () => {
  const run = (progress: unknown) => ({ id: 'run1', project_id: P, local_run_id: '20261130-100000-abcd', kind: 'scorecard', status: 'running', start_url: 'https://app.example.com/', started_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z', current_progress: progress })

  it('captures the next pages: the screenshot is copied into the bucket, the page row saved', async () => {
    state.scrape = { markdown: '# Home\n\nWelcome to the example app, where your plans live.', screenshot: 'https://storage.googleapis.com/firecrawl-shots/shot.png' }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      const { db, call, uploads } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/', 'https://app.example.com/pricing'], 'phone'))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(r.body.data).toMatchObject({ status: 'running', captured: 2, total: 2, step: 'score' })
      // The pages are captured together (Promise.all in advance), so the uploads and the page rows
      // land in either order (each row is its own upsert; reads do not depend on insert order).
      // Every page's screenshot and row must be there. Compared in order, the uploads failed PR
      // #1469's CI once and the rows failed PR #1470's (2026-12-11/12).
      expect([...uploads].sort()).toEqual([`${P}/run1/scorecard/pricing/settled.png`, `${P}/run1/scorecard/root/settled.png`])
      expect(db.tables.ux_surfaces!.map((s) => s.path).sort()).toEqual(['/', '/pricing'])
      expect((db.tables.ux_runs![0]!.current_progress as { leaseUntil: unknown }).leaseUntil).toBeNull()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('records a page whose screenshot did not come back, instead of failing silently', async () => {
    state.scrape = { markdown: '# Home' }
    const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/'], 'desktop'))] })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect((r.body.data?.failed as Array<{ why: string }>)[0]!.why).toMatch(/No screenshot/)
    expect(db.tables.ux_surfaces![0]).toMatchObject({ status: 'blocked' })
  })

  it("scores through the scorecard's own route, then groups and closes the run", async () => {
    const p = { ...newSiteCheckProgress(['https://app.example.com/'], 'phone'), captured: 1 }
    const { db, call } = setup({ runs: [run(p)] })
    db.tables.ux_surfaces!.push({ run_id: 'run1', path: '/', label: 'Home', facts: { key: '/' }, scorecard: null, note: null, thumbs: { scorecard: ['root/settled.png'] } })
    const scored = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(scored.body.data).toMatchObject({ status: 'running', scored: 1, step: 'group' })
    db.tables.ux_runs![0]!.updated_at = '2026-11-30T10:05:00Z'
    const closed = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(closed.body.data).toMatchObject({ status: 'done', step: 'done' })
  })

  it('waits while another call holds the job', async () => {
    const { call, uploads } = setup({ runs: [run({ ...newSiteCheckProgress(['https://app.example.com/'], 'phone'), leaseUntil: '2999-01-01T00:00:00Z' })] })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
    expect(r.body.data).toMatchObject({ status: 'running', captured: 0 })
    expect(uploads).toHaveLength(0)
  })

  const withShot = async (fn: () => Promise<void>) => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      await fn()
    } finally {
      globalThis.fetch = realFetch
    }
  }
  const LOADED = '<body><main><h1>Article 12</h1><p>A short story about a quick brown fox that jumps over the lazy dog.</p></main></body>'
  const SKELETON = '<body><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><p>Menu</p></body>'

  it('retries a page that had not loaded with a longer wait, and uses the loaded capture', async () => {
    state.scrapeByWait = {
      normal: { markdown: 'Menu', screenshot: 'https://storage.googleapis.com/firecrawl-shots/a.png', html: SKELETON },
      long: { markdown: '# Article 12', screenshot: 'https://storage.googleapis.com/firecrawl-shots/b.png', html: LOADED, metadata: { version: '2.4.0' } },
    }
    await withShot(async () => {
      const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/page-12'], 'phone', { version: { appVersion: '2.3.0', buildNumber: null, from: 'reports' } }))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(state.waits).toEqual(['normal', 'long'])
      expect(r.body.data).toMatchObject({ captured: 1, failed: [], notLoaded: 0, step: 'score', version: { appVersion: '2.4.0', from: 'site' } })
      expect(db.tables.ux_surfaces![0]).toMatchObject({ status: 'pending', note: null })
      // The site said its version: it replaces the reports' guess on the run.
      expect(db.tables.ux_runs![0]!.app_version).toBe('2.4.0')
    })
  })

  it("retakes a picture Mushi's own report sheet would be in, and keeps the clean one (R1)", async () => {
    const SHEET = { openBefore: true, openAtShot: true, showsAtShot: true }
    state.scrapeByWait = {
      normal: { markdown: '# Article 12', screenshot: 'https://storage.googleapis.com/firecrawl-shots/a.png', html: LOADED, captureGuard: SHEET },
      long: { markdown: '# Article 12', screenshot: 'https://storage.googleapis.com/firecrawl-shots/b.png', html: LOADED, captureGuard: { openBefore: true, openAtShot: true, showsAtShot: false } },
    }
    await withShot(async () => {
      const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/page-12'], 'phone'))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(state.waits).toEqual(['normal', 'long'])
      expect(r.body.data).toMatchObject({ captured: 1, failed: [] })
      expect(db.tables.ux_surfaces![0]).toMatchObject({ status: 'pending', thumbs: { scorecard: ['page-12/settled.png'] } })
    })
  })

  it('never keeps a picture the sheet stayed over on both tries', async () => {
    state.scrape = { markdown: '# Article 12', screenshot: 'https://storage.googleapis.com/firecrawl-shots/a.png', html: LOADED, captureGuard: { openBefore: true, openAtShot: true, showsAtShot: true } }
    await withShot(async () => {
      const { db, call, uploads } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/page-12'], 'phone'))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect((r.body.data!.failed as Array<{ why: string }>)[0]!.why).toBe(SITE_CHECK_SHEET_NOTE)
      expect(uploads).toEqual([])
      expect(db.tables.ux_surfaces).toEqual([])
    })
  })

  it('a page still loading after the retry is shown as "did not finish loading" and never scored', async () => {
    state.scrape = { markdown: 'Menu', screenshot: 'https://storage.googleapis.com/firecrawl-shots/a.png', html: SKELETON }
    await withShot(async () => {
      const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/page-12'], 'phone'))] })
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(r.body.data).toMatchObject({ captured: 1, notLoaded: 1, step: 'group' })
      expect((r.body.data!.failed as Array<{ code?: string; why: string }>)[0]).toMatchObject({ code: 'not_loaded', why: expect.stringContaining(SITE_CHECK_NOT_LOADED_NOTE) })
      expect(db.tables.ux_surfaces![0]).toMatchObject({ status: 'blocked', note: expect.stringMatching(/^Did not finish loading/), thumbs: { scorecard: ['page-12/settled.png'] } })
    })
  })

  it('on the edge runtime, advance only makes sure the server loop runs, and answers at once', async () => {
    const loops: Array<Promise<unknown>> = []
    const { call, uploads } = setup({
      runs: [{ ...run(newSiteCheckProgress(['https://app.example.com/'], 'phone')), created_by: 'u1' }],
      deps: { background: () => (p: Promise<unknown>) => loops.push(p), ownAs: () => async () => ({ ok: true, data: {} }) },
    })
    state.scrape = { markdown: '# Home', screenshot: 'https://storage.googleapis.com/firecrawl-shots/shot.png', html: LOADED }
    await withShot(async () => {
      const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261130-100000-abcd' })
      expect(r.body.data).toMatchObject({ status: 'running', captured: 0 })
      expect(loops).toHaveLength(1)
      await Promise.all(loops)
    })
    expect(uploads).toHaveLength(1)
  })
})

describe('the server runs the check by itself', () => {
  const run = (over: Record<string, unknown> = {}) => ({
    id: 'run1',
    project_id: P,
    local_run_id: '20261130-100000-abcd',
    kind: 'scorecard',
    status: 'running',
    start_url: 'https://app.example.com/',
    started_at: new Date().toISOString(),
    updated_at: '2026-11-30T10:00:00Z',
    created_by: 'u1',
    current_progress: newSiteCheckProgress(['https://app.example.com/', 'https://app.example.com/pricing'], 'desktop'),
    ...over,
  })

  it('the loop captures, scores, groups and closes as the member who started it, with no browser', async () => {
    state.scrape = { markdown: '# Home', screenshot: 'https://storage.googleapis.com/firecrawl-shots/shot.png', html: '<body><p>Welcome to the example app, where things happen.</p></body>' }
    const calls: string[] = []
    const actors: string[] = []
    const { db } = setup({ runs: [run()] })
    const ownAs = (actor: string) => {
      actors.push(actor)
      return async (path: string) => {
        calls.push(path.replace(/^.*\/ux-scorecard\/[^/]+/, ''))
        return { ok: true, data: {} }
      }
    }
    const realFetch = globalThis.fetch
    // Two different pictures: identical ones fold into one tile (look-alikes).
    let n = 0
    globalThis.fetch = (async () => new Response(new Uint8Array([0x89, 0x50, n++]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      await routes.driveSiteCheck(db as never, 'run1', { ownAs, background: () => null, versionTxt: async () => null })
    } finally {
      globalThis.fetch = realFetch
    }
    expect(calls).toEqual(['/score', '/score', '/group', ''])
    expect(new Set(actors)).toEqual(new Set(['u1']))
    const p = db.tables.ux_runs![0]!.current_progress as { grouped: boolean; leaseUntil: string | null; scored: string[] }
    expect(p).toMatchObject({ grouped: true, leaseUntil: null, scored: ['/', '/pricing'] })
  })

  it('the loop hands the lease back at every save, so a worker shut down between steps costs one tick, not the lease', async () => {
    state.scrape = { markdown: '# Home', screenshot: 'https://storage.googleapis.com/firecrawl-shots/shot.png', html: '<body><p>Welcome to the example app, where things happen.</p></body>' }
    const { db } = setup({ runs: [run()] })
    const leases: Array<string | null> = []
    const from = (db as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db)
    ;(db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = from(t)
      if (t !== 'ux_runs') return q
      const update = (q.update as (v: Record<string, unknown>) => unknown).bind(q)
      q.update = (v: Record<string, unknown>) => {
        const cp = v.current_progress as { leaseUntil?: string | null } | undefined
        if (cp && 'leaseUntil' in cp) leases.push(cp.leaseUntil ?? null)
        return update(v)
      }
      return q
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      await routes.driveSiteCheck(db as never, 'run1', { ownAs: () => async () => ({ ok: true, data: {} }), background: () => null, versionTxt: async () => null })
    } finally {
      globalThis.fetch = realFetch
    }
    // claim (lease set), save (lease free), for the capture and the score steps.
    expect(leases.slice(0, 4).map((l) => l !== null)).toEqual([true, false, true, false])
  })

  it('the tick stops a check older than 3 hours, picks up one no loop holds, and leaves a held one', async () => {
    const loops: Array<Promise<unknown>> = []
    const old = new Date(Date.now() - 4 * 3600_000).toISOString()
    const { db, call } = setup({
      runs: [
        run({ id: 'stale', local_run_id: '20261130-060000-aaaa', started_at: old }),
        run({ id: 'free', local_run_id: '20261130-100000-bbbb' }),
        run({ id: 'held', local_run_id: '20261130-100000-cccc', current_progress: { ...newSiteCheckProgress(['https://app.example.com/'], 'phone'), leaseUntil: '2999-01-01T00:00:00Z' } }),
        run({ id: 'upload', local_run_id: '20261130-100000-dddd', current_progress: { phase: 'other' } }),
      ],
      deps: { background: () => (p: Promise<unknown>) => loops.push(p), ownAs: () => async () => ({ ok: false, message: 'stub' }) },
    })
    state.internalOk = false
    expect((await call('POST /v1/internal/ux-site-check/tick')).status).toBe(401)
    state.internalOk = true
    const r = await call('POST /v1/internal/ux-site-check/tick')
    expect(r.status).toBe(202)
    expect(r.body.data).toEqual({ picked: 1, stopped: 1, rechecked: 0, folders: { picked: 0, stopped: 0 } })
    expect(db.tables.ux_runs!.find((x) => x.id === 'stale')).toMatchObject({ status: 'failed', error: expect.stringMatching(/more than 3 hours/) })
    expect(loops).toHaveLength(1)
    await Promise.all(loops)
    expect(db.tables.ux_runs!.find((x) => x.id === 'held')).toMatchObject({ status: 'running' })
  })

  it('cancel stops a running check and gives its budget back; a finished check stays as it is', async () => {
    const { db, call } = setup({ runs: [run()] })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/cancel', {}, { runId: '20261130-100000-abcd' })
    expect(r.body.data).toMatchObject({ status: 'stopped', total: 2 })
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'stopped' })
    expect(db.rpcCalls.some((c) => c.fn === 'release_llm_run_reservation')).toBe(true)
    const again = await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/cancel', {}, { runId: '20261130-100000-abcd' })
    expect(again.body.data).toMatchObject({ status: 'stopped' })
    state.role = 'viewer'
    expect((await call('POST /v1/admin/projects/:pid/ux-site-check/:runId/cancel', {}, { runId: '20261130-100000-abcd' })).status).toBe(403)
  })
})

describe("an address that shows the site's not-found page (live re-score 2026-12-04, yen-yen)", () => {
  it('is a not-found page by its status, or by its title or first heading', () => {
    expect(siteNotFound({ statusCode: 404, title: 'Home' })).toBe(true)
    expect(siteNotFound({ statusCode: '410' })).toBe(true)
    expect(siteNotFound({ statusCode: 200, title: '404 · yen-yen' })).toBe(true)
    expect(siteNotFound({ title: 'Oops', headings: ['Page not found'] })).toBe(true)
    expect(siteNotFound({ title: 'Error 404: this page does not exist' })).toBe(true)
    expect(siteNotFound({ title: "That page doesn't exist" })).toBe(true)
  })

  it('is not a page that only mentions a number or the words', () => {
    expect(siteNotFound({ statusCode: 200, title: 'yen-yen — Where did the money go?' })).toBe(false)
    expect(siteNotFound({ title: 'We fixed 404 bugs this year', headings: ['Changelog'] })).toBe(false)
    expect(siteNotFound({ title: 'Pricing', headings: ['Plans for 410 teams'] })).toBe(false)
  })

  it('stays a not-found failure through a read-back, and the status counts it apart from slow pages', () => {
    const p = newSiteCheckProgress(['https://x.example/', 'https://x.example/a', 'https://x.example/b'], 'phone')
    p.captured = 3
    p.failed = [
      { page: 'https://x.example/a', why: SITE_CHECK_NOT_FOUND_NOTE, code: 'not_found' },
      { page: 'https://x.example/b', why: 'Did not finish loading, so it was not scored.', code: 'not_loaded' },
    ]
    const back = readSiteCheckProgress(JSON.parse(JSON.stringify(p)))!
    expect(back.failed.map((f) => f.code)).toEqual(['not_found', 'not_loaded'])
    expect(siteCheckStatus(back)).toMatchObject({ notFound: 1, notLoaded: 1 })
  })
})

describe('which pages a check takes when visits are thin', () => {
  const links = ['https://x.example/app/pricing', 'https://x.example/app/docs']
  it('fills the pages after the few visited ones from the site map', () => {
    const r = rankSitePages('https://x.example/app', { visits: [{ route: '/app/inbox', visits: 3 }], links })
    expect(r.pages).toEqual(['https://x.example/app', 'https://x.example/app/inbox', 'https://x.example/app/pricing', 'https://x.example/app/docs'])
  })
  it('takes the site map alone when no browser visit is left', () => {
    expect(rankSitePages('https://x.example/app', { visits: [], links }).pages).toEqual(['https://x.example/app', 'https://x.example/app/pricing', 'https://x.example/app/docs'])
  })
})

describe('what a check covered, and pages that are not what they seem (glot.it, 5 Dec 2026)', () => {
  const run = (progress: unknown) => ({ id: 'run1', project_id: P, local_run_id: '20261209-100000-abcd', kind: 'scorecard', status: 'running', start_url: 'https://app.example.com/', started_at: '2026-12-09T10:00:00Z', updated_at: '2026-12-09T10:00:00Z', created_by: 'u1', current_progress: progress })
  const shot = (name: string) => `https://storage.googleapis.com/firecrawl-shots/${name}.png`
  const nf = { title: 'Shop', markdown: '# You wandered off the path\n\nNothing lives here. Back to your words.', screenshot: shot('nf') }
  const realFetch = globalThis.fetch
  const pictures = () => {
    // Each picture's bytes are its own address: the same address is the same picture.
    globalThis.fetch = (async (u: string | URL | Request) => new Response(new TextEncoder().encode(String(u)), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
  }
  const advance = (call: ReturnType<typeof setup>['call']) => call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261209-100000-abcd' })

  it('opens a new check with the not-found probe first, and says it covers the app signed out', async () => {
    const { db, call } = setup({ tables: { project_codebase_files: [{ project_id: P, file_path: 'app/me/page.tsx' }, { project_id: P, file_path: 'app/settings/page.tsx' }] } })
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })
    expect(r.body.data).toMatchObject({ scope: 'app', scopeLabel: 'Your app, signed out', pages: 3 })
    const row = db.tables.ux_runs![0]!
    expect(row.detail).toBe('Check my site · Your app, signed out · viewport 412x915')
    expect((row.current_progress as { pages: string[] }).pages).toEqual(['https://app.example.com/', 'https://app.example.com/me', 'https://app.example.com/settings'])
    expect(row.current_progress).toMatchObject({ probed: false })
  })

  it("probes, then marks a page that shows the site's own not-found page, a redirect, and a look-alike, none scored", async () => {
    pictures()
    try {
      state.scrapeByPath = {
        nf,
        '/': { title: 'Shop', markdown: '# Your words\n\nhola, bonjour and ciao are waiting for you today.', screenshot: shot('home') },
        '/me': { ...nf, screenshot: shot('nf-me') },
        '/settings': { title: 'Shop', markdown: '# Preferences\n\nLanguage English, theme light, reminders on.', screenshot: shot('prefs'), finalUrl: 'https://app.example.com/account?tab=preferences' },
        '/account': { title: 'Shop', markdown: '# Preferences\n\nLanguage English, theme light, reminders on.', screenshot: shot('prefs') },
      }
      const pages = ['https://app.example.com/', 'https://app.example.com/me', 'https://app.example.com/settings', 'https://app.example.com/account']
      const { db, call } = setup({ runs: [run(newSiteCheckProgress(pages, 'phone', { scope: 'app', kinds: ['app', 'app', 'app', 'app'], probe: true }))] })
      expect((await advance(call)).body.data).toMatchObject({ step: 'capture', captured: 0 })
      expect(db.tables.ux_runs![0]!.current_progress).toMatchObject({ probed: true, nfPrint: { heading: 'You wandered off the path' } })
      expect(db.tables.ux_surfaces).toHaveLength(0)
      await advance(call)
      const r = await advance(call)
      expect(r.body.data).toMatchObject({ captured: 4, notFound: 1, lookAlike: 1, scope: 'app' })
      const p = readSiteCheckProgress(db.tables.ux_runs![0]!.current_progress)!
      expect(p.failed.map((f) => [new URL(f.page).pathname, f.code])).toEqual([['/me', 'not_found'], ['/account', 'look_alike']])
      expect(p.info['https://app.example.com/settings']).toMatchObject({ final: '/account?tab=preferences', like: 2 })
      const account = db.tables.ux_surfaces!.find((x) => x.path === '/account')!
      expect(account).toMatchObject({ status: 'blocked' })
      expect(String(account.note)).toMatch(/settings/)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('never reads a screenshot address that is not public https', async () => {
    let fetched = 0
    globalThis.fetch = (async () => (fetched++, new Response(new Uint8Array([1]), { status: 200, headers: { 'content-type': 'image/png' } }))) as typeof fetch
    try {
      state.scrape = { markdown: '# Home\n\nWelcome to the example app, where your plans live.', screenshot: 'http://169.254.169.254/latest/meta-data' }
      const { db, call } = setup({ runs: [run(newSiteCheckProgress(['https://app.example.com/'], 'phone'))] })
      const r = await advance(call)
      expect((r.body.data?.failed as Array<{ why: string }>)[0]!.why).toMatch(/refused/)
      expect(fetched).toBe(0)
      expect(db.tables.ux_surfaces).toHaveLength(0)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('says a self-hosted Firecrawl cannot take screenshots, instead of starting a check that fails', async () => {
    state.selfHosted = true
    const { db, call } = setup()
    const r = await call('POST /v1/admin/projects/:pid/ux-site-check', { url: 'https://app.example.com/' })
    expect(r.status).toBe(409)
    expect(r.body.error).toMatchObject({ code: 'PROVIDER_CANNOT' })
    expect(r.body.error!.message).toMatch(/cannot take screenshots/)
    expect(db.tables.ux_runs).toHaveLength(0)
    const g = await call('GET /v1/admin/projects/:pid/ux-site-check')
    expect(g.body.data).toMatchObject({ firecrawl: true })
    expect(String(g.body.data!.firecrawlCannot)).toMatch(/your own computer/)
  })
})

describe('a single-page app with one title and header on every page', () => {
  it('captures the address alone first, so its shared title and header never mark the other pages not found', async () => {
    const shot = (name: string) => `https://storage.googleapis.com/firecrawl-shots/${name}.png`
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (u: string | URL | Request) => new Response(new TextEncoder().encode(String(u)), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch
    try {
      state.scrapeByPath = {
        nf: { title: 'Shop', markdown: '# Shop menu\n\nSorry, this page is gone. Go back home and keep shopping.', screenshot: shot('nf') },
        '/': { title: 'Shop', markdown: '# Shop menu\n\nOur best sellers this week, with free delivery over 50 euros.', screenshot: shot('home') },
        '/shoes': { title: 'Shop', markdown: '# Shop menu\n\nShoes in every size, sorted by price and colour.', screenshot: shot('shoes') },
        '/gone': { title: 'Shop', markdown: '# Shop menu\n\nSorry, this page is gone. Go back home and keep shopping.', screenshot: shot('gone') },
      }
      const pages = ['https://app.example.com/', 'https://app.example.com/shoes', 'https://app.example.com/gone']
      const run = { id: 'run1', project_id: P, local_run_id: '20261209-110000-abcd', kind: 'scorecard', status: 'running', start_url: 'https://app.example.com/', started_at: '2026-12-09T11:00:00Z', updated_at: '2026-12-09T11:00:00Z', created_by: 'u1', current_progress: newSiteCheckProgress(pages, 'phone', { scope: 'app', kinds: ['app', 'app', 'app'], probe: true }) }
      const { db, call } = setup({ runs: [run] })
      const advance = () => call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: '20261209-110000-abcd' })
      await advance()
      expect((await advance()).body.data).toMatchObject({ captured: 1 })
      expect((await advance()).body.data).toMatchObject({ captured: 3, notFound: 1 })
      const p = readSiteCheckProgress(db.tables.ux_runs![0]!.current_progress)!
      expect(p.failed.map((f) => new URL(f.page).pathname)).toEqual(['/gone'])
      expect(p.nfPrint?.heading).toBe('')
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

// Completion review 2026-12-14 (T4/M3): Firecrawl out of credits, or refusing the key, ended the check
// as failed ("The check stopped: …"), or as a check of pages none of which were captured. Nothing
// about the site was learned: the check did not run, and says why.
describe('a check Firecrawl stops did not run', () => {
  const RUN_ID = '20261214-100000-dnr1'
  const run = (progress: unknown, extra: Record<string, unknown> = {}) => ({ id: 'run1', project_id: P, local_run_id: RUN_ID, kind: 'scorecard', status: 'running', start_url: 'https://app.example.com/', started_at: '2026-12-14T10:00:00Z', updated_at: '2026-12-14T10:00:00Z', current_progress: progress, ...extra })
  const pages = ['https://app.example.com/', 'https://app.example.com/pricing']
  const advance = (call: ReturnType<typeof setup>['call']) => call('POST /v1/admin/projects/:pid/ux-site-check/:runId/advance', {}, { runId: RUN_ID })

  it('out of credits at the first call (the not-found probe): stopped with the reason, never failed', async () => {
    state.shotError = 'FIRECRAWL_NO_CREDITS'
    const { db, call } = setup({ runs: [run({ ...newSiteCheckProgress(pages, 'phone'), probed: false, captured: 0 })] })
    const r = await advance(call)
    expect(r.body.data).toMatchObject({ status: 'stopped', didNotRun: 'The Firecrawl account is out of credits.' })
    const row = db.tables.ux_runs![0]!
    expect(row.status).toBe('stopped')
    expect(row.error).toBe('Did not run: The Firecrawl account is out of credits.')
    expect(String(row.error)).not.toMatch(/The check stopped/)
  })

  it('a refused key while taking pictures stops the whole check, not one page at a time', async () => {
    state.shotError = 'FIRECRAWL_AUTH_FAILED'
    const { db, call } = setup({ runs: [run({ ...newSiteCheckProgress(pages, 'phone'), probed: true })] })
    const r = await advance(call)
    expect(r.body.data).toMatchObject({ status: 'stopped', didNotRun: expect.stringMatching(/^Firecrawl rejected the key/) })
    expect(db.tables.ux_runs![0]!.status).toBe('stopped')
    expect((r.body.data!.failed as unknown[]).length).toBe(0)
  })

  it('a later look at the stopped check still says why it did not run; a cancel says nothing', async () => {
    const p = { ...newSiteCheckProgress(pages, 'phone'), probed: true }
    const { call } = setup({ runs: [run(p, { status: 'stopped', error: 'Did not run: The Firecrawl account is out of credits.' })] })
    expect((await advance(call)).body.data).toMatchObject({ status: 'stopped', didNotRun: 'The Firecrawl account is out of credits.' })
    const cancelled = setup({ runs: [run(p, { status: 'stopped', error: null })] })
    expect((await advance(cancelled.call)).body.data).toMatchObject({ status: 'stopped', didNotRun: null })
  })
})
