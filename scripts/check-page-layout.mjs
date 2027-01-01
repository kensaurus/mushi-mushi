#!/usr/bin/env node
/**
 * Console IA guards C1, C1b, C3b and C5 (r13, "one job per view"), measured in a real browser on
 * the built console with synthetic fixtures:
 *   C1   a page's default view is at most 2.5 viewports tall at 1440×900;
 *   C1b  at most 4 viewports at 390×900;
 *   C3b  no visible code block over 20 lines outside a collapse;
 *   C6   its first load at 1440 shifts the layout by at most 0.1 (cumulative layout shift, the
 *        Web Vitals "good" line; review P2-13, 2026-12-09: a report page measured 0.445).
 *   C7   it uses the width at 1440 (desktop use; owner, 2026-12-10: "why is everything simply stacked
 *        on top of each other aligned to the left?"). Measured on ink, not boxes, because a block
 *        box is always the full width. Ink: every text line (a Range's client rects, clipped to the
 *        nearest box that hides overflow, so cut text counts only what shows), image, svg, canvas
 *        and form field in the page body: the page shell inside <main>, without the page header,
 *        the view tabs, open dialogs and the developer-details foot. The column is the shell's
 *        inner width (padding off). The body is cut into 8 px horizontal lines; a line "reaches"
 *        when some ink in it ends right of the column's 60 % mark. A view with two or more parts
 *        (visible children of the page root after the header, or two or more lists or tables)
 *        fails when fewer than LIMITS.reach of its inked lines reach: most of the page is one left
 *        column over less than 60 % of the width. Baseline 2026-12-10, master → this branch, same
 *        fixtures: Fixes 0.41 → 0.53, Fix progress 0.44 → 0.77, UX scorecard 0.46 → 0.61, Screens
 *        0.39 → 0.52, Security 0.46 → 0.62 (six findings 0.23 → 0.63), First-time user test
 *        0.48 → 0.88, Personas 0.39 → 0.88, User stories 0.36 → 0.58, Full-stack audit 0.20 → 0.93.
 *        A stray right-aligned pill lifts only its own lines; an aside, rows whose actions sit at the
 *        right edge, or a card grid that fills the width lift the whole view.
 *   C8   every link, button and form field outside a sentence has a hit box of at least 24 × 24 px at
 *        1440 (WCAG 2.2 2.5.8; owner's console audit 2026-12-16: Home had 39 of 51 controls under 24 px).
 *        The rule lives in page-layout/targets.mjs, shared with live measurement. TARGETS_KNOWN holds a
 *        page's count when the guard landed; it may only go down.
 *   C9   no sentence a person must read is set under 14 px at 1440: a block whose own text under 14 px
 *        holds 7+ words fails (ADR 0078's body role; owner's console audit 2026-12-16, live before:
 *        Home 32, Bugs 1, Promises 57). Labels, headers, chips, code and anything marked `data-meta`
 *        (a scope line, a timestamp, a unit, a row's name) stay small. The rule lives in
 *        page-layout/sentences.mjs, shared with live measurement. SENTENCES_KNOWN holds a page's
 *        count when the guard landed; it may only go down.
 *   C10  at 1440 and at 390, no control sits so close to the next that a tap can land on the neighbour
 *        (2.5.8 spacing, and the invisible hit area C8 relies on; owner's recheck 2026-12-16). Same
 *        file; `crowdedSelfTest` first proves the rule still sees a crowded column.
 *   C11  at 390 the page never scrolls sideways. The console scrolls inside <main>, so main and what
 *        holds it are measured, not the window (2026-12-22: Screens was 50 px too wide on a phone).
 *   C12  at 1440 and at 390, no (i) stands alone on a line: it explains the label it stands beside.
 *        `loneHints` in ./page-layout/hints.mjs, with its own self-test (2026-12-24).
 *   C13  at 390 and at 360 the page has the phone's frame (ADR 0158): sections touch the screen's edges, words
 *        and marks start 16 px from them, and the content starts at most 58 px down, 102 with views, and
 *        under the two rows of a bug's way where a page has them (ADR 0176). Tables,
 *        code, charts, pictures and controls may have a box. Its views stay in sight, with nothing over
 *        them, all the way down (2026-12-25: three bars slid over them). `phoneFrame` in ./page-layout/phone.mjs, with
 *        its own self-test. PHONE_KNOWN names each exception with its reason.
 *   C14  at 1440 × 900, with five things in "Needs you" and the page's step open, the five steps and Settings are
 *        in view in the menu without scrolling (ADR 0176). `menuInView` in ./page-layout/menu.mjs.
 *   C5   its first load makes at most BUDGET API calls, the shell's included, and never the same
 *        GET twice (each call fans out into several database reads).
 *        Each measured page also returns `callKeys`, its calls in order (`METHOD /v1/…?query`, ids
 *        as :project), for MB-089's DB-reads-per-path budget (scripts/console-read-budget.mjs).
 *        The embedded Mushi SDK's own calls (its reporter feed and analytics) are not in this count:
 *        a build without its key never starts it. Their tests live in packages/web and mushi-self.
 *
 * The page runs on a stopped clock (see appClock), so a slow or busy machine counts the same calls.
 *
 * Every NAV_REGISTRY route is listed. A route is measured when scripts/page-layout/fixtures/ has
 * its fixture (`<route>.json`, slashes as `_`); until then it sits in NO_FIXTURE with a reason (the
 * burndown, release by release). A fixture may set `search` ("?view=scorecard") to measure that view
 * of its route, and `<route>@<name>.json` measures one more view of the same route.
 * Fixtures are synthetic: shapes of the API, text written for the test, ids made up.
 *
 * Needs the built console (pnpm --filter @mushi-mushi/admin build) and Playwright's Chromium.
 * Run: pnpm check:page-layout [--route /security] [--json] [--shots <dir>]
 */

import { createServer } from 'node:http'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { navEntries } from './check-status-forms.mjs'
import { batchedReads, dbReadsFor } from './console-read-budget.mjs'
import { allowedTokens, unknownTokens } from './page-layout/fixture-tokens.mjs'
import { loneHints, loneHintSelfTest } from './page-layout/hints.mjs'
import { menuInView, menuProblem } from './page-layout/menu.mjs'
import { phoneFrameProblems, phoneFrameSelfTest, phoneViewsHidden, readSettledPhoneFrame } from './page-layout/phone.mjs'
import { smallSentences } from './page-layout/sentences.mjs'
import { crowdedSelfTest, crowdedTargets, smallTargets } from './page-layout/targets.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** C13: pages allowed out of the phone's frame, each with its reason. None: a new one is a decision, not a fix. */
const PHONE_KNOWN = new Map([])

/** C8: pages with undersized targets when the guard landed (2026-12-16), each count only going down. */
export const TARGETS_KNOWN = new Map([])

/**
 * C9: pages with small reading sentences when the guard landed (2026-12-17), each count only going down.
 * The audit's pages (Home, Bugs, Promises) have no fixture here; their 0 is held by the render test in
 * apps/admin/src/lib/facts.crossPage.test.tsx and measured live. These fixture pages were outside that
 * audit and keep their count until their own pass (93 sentences on 11 views).
 */
export const SENTENCES_KNOWN = new Map([
  ['/fixes', 5],
  ['/fixes?view=pipeline [fixes@pipeline]', 9],
  ['/ux-runs?view=scorecard [ux-runs@scorecard]', 3],
  ['/screens', 11],
  ['/security', 2],
  ['/security [security@findings]', 4],
  ['/first-user-test', 11],
  ['/personas', 12],
  ['/inventory', 10],
  ['/fullstack-audit', 25],
])
const DIST = join(ROOT, 'apps/admin/dist')
const FIXTURES = join(ROOT, 'scripts/page-layout/fixtures')

export const LIMITS = { vp1440: 2.5, vp390: 4, codeLines: 20, budget: 12, cls: 0.1, reach: 0.5, rightLine: 0.6 }

/** Per-page call budgets above the default, each with the release that brings it down: in that release (DUE) the default applies. */
// Empty since r14: the shell batch (MB-089) brought /security to the 12-call default.
export const BUDGET = new Map([])

/**
 * A page's opened state: the clicks that open its detail (a drawer, then what it folds away), done at
 * 1440 and at 390. There too: no code over 20 lines, the same height limits, and no sideways scroll
 * (2026-12-07: a four-column table in the detail made 14 objects ten phone screens tall).
 */
export const OPENED = new Map([
  ['/security', ['[data-testid="security-finding-review"]', '[data-testid="security-finding-detail"] details:has([data-testid="security-drift-objects"]) > summary', '[data-testid="code-block-toggle"]']],
])

/** The release being built: a LAYOUT or BUDGET line due in it must meet the limits. */
export const DUE = 'r14'

/**
 * Pages measured but restructured in a later release: until then they may not grow past what was
 * measured (a ratchet); in their release they must meet LIMITS.
 */
export const LAYOUT = new Map([
])

/**
 * Routes with no fixture yet: the burndown. Each gains one with its restructure (r13: Security and
 * Screens; r14: the audit table's next pages). A route that has a fixture may not stay here.
 */
export const NO_FIXTURE_REASON = 'no fixture yet: measured when its restructure lands (audit table burndown, r14)'

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' }

function serveDist() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    let file = join(DIST, decodeURIComponent(url.pathname))
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, base: `http://127.0.0.1:${server.address().port}` })))
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
/** A request's fixture key: method, the API path from /v1 (or /health), ids as :project, the query kept. */
export function fixtureKey(method, href) {
  const u = new URL(href)
  // The API is the `api` edge function: …/functions/v1/api/v1/admin/… → /v1/admin/…; …/api/health → /health.
  const m = u.pathname.match(/\/api(\/v1\/.*|\/health)$/)
  if (!m) return null
  return `${method} ${m[1].replace(UUID, ':project')}${u.search.replace(UUID, ':project')}`
}

const FAKE_USER = { id: '00000000-0000-4000-8000-0000000000aa', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.test', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-11-30T10:00:00Z' }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const FAKE_JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: FAKE_USER.id, role: 'authenticated', aud: 'authenticated', exp: 4102444800 })}.fixture`
/** The app stored from the last visit: the measured link names another one, the harder case (2026-12-07). */
const LAST_APP = '00000000-0000-4000-8000-0000000000bb'
const FAKE_SESSION = { access_token: FAKE_JWT, token_type: 'bearer', expires_in: 31536000, expires_at: 4102444800, refresh_token: 'fixture', user: FAKE_USER }

/**
 * Answer orders a first load is run in besides the plain one, each a fixed shuffle: a page must not
 * ask for the same thing twice because one answer came back late (2026-12-07: a link to an app the
 * browser had not stored loaded its page twice when the project list was slow).
 */
const LATE_ANSWERS = [1, 2]

/** App time a request takes, the same for every one: longer than the shell batch's 25 ms window. */
const ROUND_TRIP_MS = 50
/** A first load is over after this much app time with nothing asked for. */
const QUIET_MS = 1500
/** A page still asking after this much app time never settles: a failure. */
const MAX_LOAD_MS = 30_000

/**
 * The page's clock, moved only from here. On the machine's own clock the counts changed with its
 * speed (2026-12-07): a busy one stopped waiting before the page had asked for everything, and could
 * split the shell's batched reads. Each step lets the page finish its work, moves the clock one round trip,
 * then answers what was asked for, in order.
 */
async function appClock(ctx, shuffle = 0) {
  // A realtime socket that opens and says nothing: never the live one, and no reload when it drops.
  await ctx.routeWebSocket(/.*/, () => {})
  await ctx.clock.install({ time: new Date('2026-12-07T06:00:00Z') })
  const waiting = []
  let round = 0
  let seed = shuffle
  // Up to 40 round trips (2 s) late, the same on every run.
  const late = () => {
    if (!shuffle) return 0
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * 40)
  }
  const done = async (req) => { await (await req.response())?.finished() }
  return {
    /** Hold a request until its round trip is over; `answer` then fulfils or continues it. */
    hold: (req, answer) => new Promise((resolve) => waiting.push({ due: round + late(), go: async () => { resolve(); await answer(); await done(req).catch(() => null) } })),
    start: (page) => page.clock.pauseAt(new Date('2026-12-07T06:00:01Z')),
    /** Run the page for `ms` of app time with nothing asked for; false when it never gets there. */
    async run(page, ms) {
      // Background tasks run once the page has nothing else to do; the stopped clock leaves them alone.
      const idle = () => page.evaluate(async () => { for (let i = 0; i < 3; i++) await scheduler.postTask(() => {}, { priority: 'background' }) })
      for (let quiet = 0, total = 0; quiet < ms; total += ROUND_TRIP_MS) {
        if (total >= MAX_LOAD_MS) return false
        await idle()
        await page.clock.runFor(ROUND_TRIP_MS)
        await idle()
        quiet = waiting.length ? 0 : quiet + ROUND_TRIP_MS
        round += 1
        for (const w of waiting.filter((x) => x.due < round)) {
          waiting.splice(waiting.indexOf(w), 1)
          await w.go()
        }
      }
      return true
    },
  }
}

/**
 * C7: the share of the body's 8 px lines whose ink reaches right of the column's 60 % mark, at the
 * current width. Runs in the page. `parts` counts the root's visible children after the header, or 2
 * when it holds two or more lists or tables.
 */
function desktopUse(line) {
  const main = document.querySelector('main')
  const shell = main?.querySelector('[data-page-width]') ?? main
  if (!shell) return { reach: null, parts: 0 }
  const cs = getComputedStyle(shell)
  const box = shell.getBoundingClientRect()
  const left = box.left + parseFloat(cs.paddingLeft)
  const right = box.right - parseFloat(cs.paddingRight)
  const cut = left + (right - left) * line
  // Decorative marks (aria-hidden glyphs, a row's ▸) are ink too: what counts is what shows.
  const skip = '[data-page-header], [role="dialog"], [role="tablist"], [data-view-tabs], #page-foot-slot'
  const shown = (el) => {
    if (!el || el.closest(skip) || el.closest('details:not([open]) > :not(summary)')) return false
    const st = getComputedStyle(el)
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0
  }
  const BAND = 8
  const bands = new Set()
  const reach = new Set()
  // Text cut at its box (truncate) reports its whole line: clip to the nearest box that hides overflow.
  const clipOf = (el) => {
    let lo = left
    let hi = right
    for (let e = el; e && e !== shell; e = e.parentElement) {
      const ox = getComputedStyle(e).overflowX
      if (ox !== 'visible') {
        const b = e.getBoundingClientRect()
        lo = Math.max(lo, b.left)
        hi = Math.min(hi, b.right)
      }
    }
    return [lo, hi]
  }
  const add = (r, [lo, hi] = [left, right]) => {
    const l = Math.max(r.left, lo)
    const rr = Math.min(r.right, hi)
    if (rr <= l || r.height <= 0) return
    // Bands: which 8 px strips of the page hold ink, and which of them reach past the line.
    for (let y = Math.floor(r.top / BAND); y * BAND < r.bottom; y++) {
      bands.add(y)
      if (rr > cut) reach.add(y)
    }
  }
  const walk = document.createTreeWalker(shell, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent.trim() || !shown(n.parentElement)) continue
    range.selectNodeContents(n)
    const clip = clipOf(n.parentElement)
    for (const r of range.getClientRects()) add(r, clip)
  }
  for (const el of shell.querySelectorAll('img, svg, canvas, video, input:not([type="hidden"]), select, textarea')) {
    if (!shown(el) || el.parentElement?.closest('svg')) continue
    const clip = clipOf(el.parentElement)
    for (const r of el.getClientRects()) add(r, clip)
  }
  const root = shell.querySelector(':scope > :not(#page-foot-slot)') ?? shell
  const visible = (el) => el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0
  const children = [...root.children].filter((el) => !el.matches('[data-page-header]') && visible(el)).length
  const lists = [...root.querySelectorAll('ul, ol, table')].filter((el) => visible(el) && !el.closest(skip) && !el.parentElement.closest('ul, ol, table')).length
  const round = (x) => Math.round(x * 1000) / 1000
  return { reach: bands.size ? round(reach.size / bands.size) : null, parts: Math.max(children, lists >= 2 ? 2 : 0) }
}

/**
 * How many pixels the page itself scrolls sideways (C11). The console scrolls inside `main`, so the
 * window's own width says nothing: look at main and what holds it. A wide table in its own scroller
 * is fine and is not counted. (2026-12-22: Screens was 50 px too wide at 390 and every check passed.)
 */
export function sidewaysScroll() {
  let el = document.querySelector('main') ?? document.body
  let most = 0
  for (; el; el = el.parentElement) {
    const scrolls = el === document.documentElement || ['auto', 'scroll'].includes(getComputedStyle(el).overflowX)
    if (scrolls) most = Math.max(most, el.scrollWidth - el.clientWidth)
  }
  return most > 1 ? most : 0
}

/** One page, one fresh browser context: the default view at 1440, its calls, then the same view at 390. */
async function measure(browser, base, route, fixture, shell, shots = null, shuffle = 0) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  const clock = await appClock(ctx, shuffle)
  // C6: every layout shift not caused by input, from the first paint on.
  await ctx.addInitScript(() => {
    window.__mushiCls = 0
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__mushiCls += e.value }).observe({ type: 'layout-shift', buffered: true })
    } catch { /* no layout-shift entries in this browser: C6 reads 0 */ }
  })
  await ctx.addInitScript(([session, lastApp]) => {
    if (!localStorage.getItem('mushi:active_project_id')) localStorage.setItem('mushi:active_project_id', lastApp)
    const get = Storage.prototype.getItem
    Storage.prototype.getItem = function (k) { return /^sb-.*-auth-token$/.test(k) ? JSON.stringify(session) : get.call(this, k) }
  }, [FAKE_SESSION, LAST_APP])
  const calls = []
  const misses = []
  await ctx.route('**/*', async (r) => {
    const req = r.request()
    const href = req.url()
    if (req.isNavigationRequest()) return r.continue()
    if (href.startsWith(base)) return clock.hold(req, () => r.continue())
    if (/\/auth\/v1\/user/.test(href)) return clock.hold(req, () => r.fulfill({ json: FAKE_USER }))
    if (/\/auth\/v1\/token/.test(href)) return clock.hold(req, () => r.fulfill({ json: FAKE_SESSION }))
    const key = fixtureKey(req.method(), href)
    if (req.method() === 'OPTIONS') return r.abort()
    // Any other read of the API or the database is unhandled: a failure, never an empty render.
    if (!key) {
      if (/\/(rest|functions)\/v1\//.test(href)) misses.push(`${req.method()} ${new URL(href).pathname}`)
      return r.abort()
    }
    calls.push(key)
    const answerOf = (k) => fixture.responses[k] ?? fixture.responses[k.split('?')[0]] ?? shell[k] ?? shell[k.split('?')[0]]
    // The shell batch (lib/shellBatch.ts) is one call: a line per read, each from its own fixture.
    const parts = batchedReads(key)
    if (parts[0] !== key) {
      const asked = new URL(href).searchParams.getAll('get')
      misses.push(...parts.filter((k) => !answerOf(k)))
      return clock.hold(req, () => r.fulfill({ contentType: 'application/x-ndjson', body: parts.map((k, i) => `${JSON.stringify({ path: asked[i], status: answerOf(k) ? 200 : 404, body: answerOf(k) ?? null })}\n`).join('') }))
    }
    const body = answerOf(key)
    if (req.method() !== 'GET') return clock.hold(req, () => r.fulfill({ json: { ok: true, data: null } }))
    if (!body) misses.push(key)
    return clock.hold(req, () => r.fulfill(body ? { json: body } : { status: 404, json: { ok: false, error: { code: 'NO_FIXTURE', message: key } } }))
  })
  const page = await ctx.newPage()
  await clock.start(page)
  const projectId = shell['GET /v1/admin/projects']?.data?.projects?.[0]?.id
  const search = fixture.search ?? ''
  const address = `${base}${route}${search}${projectId ? `${search ? '&' : '?'}project=${projectId}` : ''}`
  await page.goto(address, { waitUntil: 'commit' })
  const settled = await clock.run(page, QUIET_MS)
  const twice = () => [...new Set(calls.filter((c, i) => c.startsWith('GET ') && calls.indexOf(c) !== i))]
  if (shuffle) {
    await ctx.close()
    // Reported, not budgeted (the budget holds the plain order): a late order has made one call more than
    // the plain one with nothing read twice (/screens 8, 2026-12-07, once in three runs). Not a split shell
    // batch: one batch call each time. The calls not in the plain order are listed so the next one is named.
    const shellBatches = calls.filter((c) => c.startsWith('GET /v1/admin/workspace/shell')).length
    return { shuffle, settled, repeats: twice(), calls: calls.length, shellBatches, callKeys: [...calls] }
  }
  const view = () => page.evaluate((maxLines) => {
    const main = document.querySelector('main') ?? document.body
    let h = document.scrollingElement.scrollHeight
    for (let e = main; e; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight + 4) { h = e.scrollHeight; break }
    }
    const visible = (e) => !!(e.offsetParent || e.getClientRects().length) && !e.closest('details:not([open])')
    const longCode = [...main.querySelectorAll('pre')].filter(visible).map((e) => e.textContent.split('\n').length).filter((n) => n > maxLines)
    return { vp: Math.round((h / window.innerHeight) * 100) / 100, longCode, title: document.title }
  }, LIMITS.codeLines)
  const shot = async (w) => {
    if (!shots) return
    const name = `${shots}/${fixture.label ?? (route.slice(1).replace(/\//g, '_') || 'home')}-${w}`
    await page.screenshot({ path: `${name}.png` })
    // The page scrolls inside its own container: give the window its full height for the tall picture.
    const h = await page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].map((e) => e.scrollHeight)))
    const vh = page.viewportSize().height
    await page.setViewportSize({ width: w, height: Math.min(Math.max(vh, h + 60), 12000) })
    await clock.run(page, 400)
    await page.screenshot({ path: `${name}-tall.png` })
    await page.setViewportSize({ width: w, height: vh })
    await clock.run(page, 300)
  }
  const at1440 = await view()
  const use1440 = await page.evaluate(desktopUse, LIMITS.rightLine)
  const cls1440 = Math.round((await page.evaluate(() => window.__mushiCls ?? 0)) * 1000) / 1000
  const targets1440 = await page.evaluate(smallTargets)
  const sentences1440 = await page.evaluate(smallSentences)
  const menu = await page.evaluate(menuInView)
  const crowded = [[1440, (await page.evaluate(crowdedTargets)).pairs]]
  const lone = [[1440, (await page.evaluate(loneHints)).lone]]
  await shot(1440)
  await page.setViewportSize({ width: 390, height: 900 })
  await clock.run(page, 600)
  const at390 = await view()
  const sideways390 = await page.evaluate(sidewaysScroll)
  await shot(390)
  crowded.push([390, (await page.evaluate(crowdedTargets)).pairs])
  lone.push([390, (await page.evaluate(loneHints)).lone])
  // The first load's calls, before the opened state reloads the page.
  const loadKeys = [...calls]
  const phone = []
  for (const w of [390, 360]) {
    await page.setViewportSize({ width: w, height: 900 })
    await clock.run(page, 400)
    // The paused clock can leave the split at its wide width; read once the widths hold.
    const frame = phoneFrameProblems(await readSettledPhoneFrame(page, () => clock.run(page, ROUND_TRIP_MS)))
    const hidden = await page.evaluate(phoneViewsHidden)
    phone.push([w, hidden ? [...frame, hidden] : frame])
  }
  const opened = []
  // The opened state belongs to the route's own fixture; a `route@view` fixture is another scenario.
  const opens = fixture.label?.includes('@') ? null : OPENED.get(route)
  for (const w of opens ? [1440, 390] : []) {
    await page.setViewportSize({ width: w, height: 900 })
    // From the page's own address: a reload would keep what the last width opened (`?finding=`).
    await page.goto(address, { waitUntil: 'commit' })
    await clock.run(page, QUIET_MS)
    for (const sel of opens) {
      await page.click(sel, { timeout: 15_000 })
      await clock.run(page, 500)
    }
    // The drawer renders outside main, in its own scroller.
    opened.push({ w, ...(await page.evaluate((maxLines) => {
      const box = document.querySelector('[role="dialog"]') ?? document.querySelector('main') ?? document.body
      const inside = [box, ...box.querySelectorAll('*')]
      const scrolls = inside.filter((e) => ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && e.tagName !== 'PRE')
      return {
        vp: Math.round((Math.max(window.innerHeight, ...scrolls.map((e) => e.scrollHeight)) / window.innerHeight) * 100) / 100,
        sideways: scrolls.some((e) => e.scrollWidth > e.clientWidth + 1),
        code: [...document.querySelectorAll('pre')].filter((e) => e.getClientRects().length && !e.closest('details:not([open])')).map((e) => e.textContent.split('\n').length).filter((n) => n > maxLines),
      }
    }, LIMITS.codeLines)) })
    if (shots) await page.screenshot({ path: `${shots}/${fixture.label ?? (route.slice(1).replace(/\//g, '_') || 'home')}-${w}-open.png` })
  }
  await ctx.close()
  const repeats = loadKeys.filter((c, i) => c.startsWith('GET ') && loadKeys.indexOf(c) !== i)
  // A `route@view` fixture names itself, so two scenarios of one route read apart.
  return { route: `${route}${search}${fixture.label?.includes('@') ? ` [${fixture.label}]` : ''}`, use1440, cls1440, targets1440, sentences1440, menu, crowded, lone, phone, vp1440: at1440.vp, vp390: at390.vp, sideways390, longCode: at1440.longCode, opened, calls: loadKeys.length, callKeys: loadKeys, repeats: [...new Set(repeats)], misses: [...new Set(misses)], settled }
}

/** Every NAV_REGISTRY route: measured if it has a fixture, else listed as not measured. */
export async function checkPageLayout({ only = null, shots = null } = {}) {
  const nav = navEntries(readFileSync(join(ROOT, 'apps/admin/src/lib/navRegistry.ts'), 'utf8'))
  const routes = [...new Set(nav.map((e) => e.path))].filter((p) => !only || p === only)
  const shell = JSON.parse(readFileSync(join(FIXTURES, '_shell.json'), 'utf8'))
  // A route's fixture, then any `<name>@<view>.json` for its other views.
  const fixturesOf = (route) => {
    const name = route.slice(1).replace(/\//g, '_') || 'home'
    const files = readdirSync(FIXTURES).filter((f) => f === `${name}.json` || (f.startsWith(`${name}@`) && f.endsWith('.json'))).sort()
    return files.map((f) => ({ label: f.slice(0, -5), ...JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) }))
  }
  if (!existsSync(join(DIST, 'index.html'))) throw new Error(`No built console at ${DIST}. Run: pnpm --filter @mushi-mushi/admin build`)
  const { chromium } = await import('playwright')
  const { server, base } = await serveDist()
  const browser = await chromium.launch()
  const measured = []
  const notMeasured = []
  try {
    const proof = await browser.newPage()
    const broken = await crowdedSelfTest(proof)
    if (broken) throw new Error(`C10 cannot be trusted: ${broken}`)
    const blind = await loneHintSelfTest(proof)
    if (blind) throw new Error(`C12 cannot be trusted: ${blind}`)
    const frameless = await phoneFrameSelfTest(proof)
    if (frameless) throw new Error(`C13 cannot be trusted: ${frameless}`)
    await proof.close()
    for (const route of routes) {
      const fxs = fixturesOf(route)
      if (!fxs.length) { notMeasured.push(route); continue }
      for (const fx of fxs) {
      const m = await measure(browser, base, route, fx, shell, shots)
      m.late = []
      for (const shuffle of LATE_ANSWERS) {
        const late = await measure(browser, base, route, fx, shell, null, shuffle)
        m.settled &&= late.settled
        m.repeats = [...new Set([...m.repeats, ...late.repeats])]
        // Calls this order made that the plain order did not (a different call, never the same GET twice).
        const extra = late.callKeys.filter((k) => !m.callKeys.includes(k))
        m.late.push({ shuffle, calls: late.calls, shellBatches: late.shellBatches, extra })
      }
      measured.push(m)
      }
    }
  } finally {
    await browser.close()
    server.close()
  }
  const violations = []
  // Fixtures stay synthetic: every word is the console code's own or from the synthetic vocabulary
  // (the same rule check-page-layout.test.mjs pins), so no real name can ship in a fixture.
  const allowed = allowedTokens(ROOT)
  for (const f of readdirSync(FIXTURES).filter((n) => n.endsWith('.json'))) {
    const unknown = unknownTokens(JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')), allowed)
    if (unknown.length) violations.push(`${f}: words that are neither code nor synthetic: ${unknown.slice(0, 5).map((u) => u.token).join(', ')}`)
  }
  for (const m of measured) {
    const more = BUDGET.get(m.route)
    const budget = more && more.wave !== DUE ? more.budget : LIMITS.budget
    const later = LAYOUT.get(m.route)
    const max = later && later.wave !== DUE ? later : LIMITS
    if (m.vp1440 > max.vp1440) violations.push(`${m.route}: C1 ${m.vp1440} viewports at 1440 (at most ${max.vp1440}${max === LIMITS ? '' : `, until ${later.wave}`})`)
    if (m.vp390 > max.vp390) violations.push(`${m.route}: C1b ${m.vp390} viewports at 390 (at most ${max.vp390}${max === LIMITS ? '' : `, until ${later.wave}`})`)
    if (m.sideways390) violations.push(`${m.route}: C11 the page scrolls ${m.sideways390} px sideways at 390 (a row or a control is wider than the phone)`)
    for (const o of m.opened) {
      const limit = o.w === 1440 ? LIMITS.vp1440 : LIMITS.vp390
      if (o.code.length) violations.push(`${m.route}: C3b opened at ${o.w}: ${o.code.length} visible code block(s) of ${o.code.join(', ')} lines (collapse past ${LIMITS.codeLines})`)
      if (o.vp > limit) violations.push(`${m.route}: opened at ${o.w}: ${o.vp} viewports (at most ${limit})`)
      if (o.sideways) violations.push(`${m.route}: opened at ${o.w}: scrolls sideways`)
    }
    if (m.longCode.length) violations.push(`${m.route}: C3b ${m.longCode.length} visible code block(s) of ${m.longCode.join(', ')} lines (collapse past ${LIMITS.codeLines})`)
    if (m.use1440.parts >= 2 && m.use1440.reach != null && m.use1440.reach < LIMITS.reach) violations.push(`${m.route}: C7 ${Math.round(m.use1440.reach * 100)} % of the inked lines reach past the 60 % line at 1440 over ${m.use1440.parts} parts (at least ${LIMITS.reach * 100} %): one left column, use the width (an aside, row columns, a card grid)`)
    if (m.cls1440 > LIMITS.cls) violations.push(`${m.route}: C6 layout shift ${m.cls1440} on first load at 1440 (limit ${LIMITS.cls})`)
    const knownTargets = TARGETS_KNOWN.get(m.route) ?? 0
    if (m.targets1440 && m.targets1440.fails.length > knownTargets) violations.push(`${m.route}: C8 ${m.targets1440.fails.length} controls under 24 × 24 px at 1440 (allowed ${knownTargets}): ${m.targets1440.fails.slice(0, 6).map((f) => `${f.what} ${f.w}×${f.h}`).join(', ')}`)
    const knownSentences = SENTENCES_KNOWN.get(m.route) ?? 0
    if (m.sentences1440 && m.sentences1440.fails.length > knownSentences) violations.push(`${m.route}: C9 ${m.sentences1440.fails.length} sentences under 14 px at 1440 (allowed ${knownSentences}; body text is text-sm, scope lines carry data-meta): ${m.sentences1440.fails.slice(0, 4).map((f) => `${f.px} px "${f.what}"`).join(', ')}`)
    const menu = menuProblem(m.menu)
    if (menu) violations.push(`${m.route}: C14 ${menu}`)
    for (const [w, pairs] of m.crowded ?? []) {
      if (pairs.length) violations.push(`${m.route}: C10 ${pairs.length} controls too close to the next one at ${w} (a tap can land on the neighbour): ${pairs.slice(0, 6).map((p) => `${p.what} ~ ${p.near} (${p.why}, ${p.gap} px apart)`).join(', ')}`)
    }
    for (const [w, lone] of m.lone ?? []) {
      if (lone.length) violations.push(`${m.route}: C12 ${lone.length} (i) alone on a line at ${w}, away from the label it explains: ${lone.slice(0, 6).map((l) => `"${l.what}" after "${l.after}"`).join(', ')}`)
    }
    for (const [w, problems] of PHONE_KNOWN.has(m.route) ? [] : (m.phone ?? [])) {
      if (problems.length) violations.push(`${m.route}: C13 not in the phone's frame at ${w}: ${problems.join('; ')}`)
    }
    if (m.calls > budget) violations.push(`${m.route}: C5 ${m.calls} API calls on first load (budget ${budget})`)
    if (!m.settled) violations.push(`${m.route}: C5 still asking for data after ${MAX_LOAD_MS / 1000} s`)
    if (m.repeats.length) violations.push(`${m.route}: C5 the same GET twice: ${m.repeats.join(', ')}`)
    if (m.misses.length) violations.push(`${m.route}: fixture has no answer for ${m.misses.join(', ')}`)
  }
  return { measured, notMeasured, violations }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv.includes('--route') ? process.argv[process.argv.indexOf('--route') + 1] : null
  const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null
  const r = await checkPageLayout({ only, shots })
  if (process.argv.includes('--json')) console.log(JSON.stringify(r))
  for (const m of r.measured) {
    // C5 counts API calls; MB-089's table turns them into database reads (paths without a count are named, not 0).
    const db = dbReadsFor(m.callKeys)
    console.log(`  ${m.route}: ${m.vp1440} vp at 1440, ${m.vp390} at 390, lines past 60% ${m.use1440.reach} over ${m.use1440.parts} parts, layout shift ${m.cls1440}, ${m.targets1440?.fails.length ?? '?'} small targets, ${m.sentences1440?.fails.length ?? '?'} small sentences, ${m.menu?.room ?? '?'} px under the menu's last step, ${m.calls} calls${m.repeats.length ? `, ${m.repeats.length} repeated` : ''}${m.opened.map((o) => `; opened ${o.vp} vp at ${o.w}`).join('')}, ${db.reads} known DB reads${db.unknown.length ? ` (${db.unknown.length} calls not counted yet)` : ''}`)
    for (const l of m.late ?? []) console.log(`    late answers ${l.shuffle}: ${l.calls} calls, ${l.shellBatches} shell batch call(s)${l.extra.length ? `; not in the plain order: ${l.extra.join(', ')}` : ''}`)
  }
  console.log(`  not measured yet (${r.notMeasured.length}): ${NO_FIXTURE_REASON}`)
  for (const v of r.violations) console.error(`✗ ${v}`)
  if (r.violations.length) {
    console.error('\nOne job per view: a default view fits 2.5 viewports at 1440 and 4 at 390, shows no long code, and loads with a small, non-repeating set of calls.')
    process.exit(1)
  }
  console.log(`✅ check-page-layout: ${r.measured.length} pages measured.`)
}
