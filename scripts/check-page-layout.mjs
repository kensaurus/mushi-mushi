#!/usr/bin/env node
/**
 * Console IA guards C1, C1b, C3b and C5 (r13, "one job per view"), measured in a real browser on
 * the built console with synthetic fixtures:
 *   C1   a page's default view is at most 2.5 viewports tall at 1440×900;
 *   C1b  at most 4 viewports at 390×900;
 *   C3b  no visible code block over 20 lines outside a collapse;
 *   C6   its first load at 1440 shifts the layout by at most 0.1 (cumulative layout shift, the
 *        Web Vitals "good" line; review P2-13, 2026-12-09: a report page measured 0.445).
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
 * its fixture; until then it sits in NO_FIXTURE with a reason (the burndown, release by release).
 * Fixtures are synthetic: shapes of the API, text written for the test, ids made up.
 *
 * Needs the built console (pnpm --filter @mushi-mushi/admin build) and Playwright's Chromium.
 * When that Chromium is installed, the chart alignment browser check runs first.
 * Without it, that check is skipped and this script does not fail for that reason.
 * Run: pnpm check:page-layout [--route /security] [--json] [--shots <dir>]
 */

import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { navEntries } from './check-status-forms.mjs'
import { batchedReads, dbReadsFor } from './console-read-budget.mjs'
import { allowedTokens, unknownTokens } from './page-layout/fixture-tokens.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'apps/admin/dist')
const FIXTURES = join(ROOT, 'scripts/page-layout/fixtures')

export const LIMITS = { vp1440: 2.5, vp390: 4, codeLines: 20, budget: 12, cls: 0.1 }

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
  await page.goto(`${base}${route}${projectId ? `?project=${projectId}` : ''}`, { waitUntil: 'commit' })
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
    const name = `${shots}/${route.slice(1).replace(/\//g, '_') || 'home'}-${w}`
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
  const cls1440 = Math.round((await page.evaluate(() => window.__mushiCls ?? 0)) * 1000) / 1000
  await shot(1440)
  await page.setViewportSize({ width: 390, height: 900 })
  await clock.run(page, 600)
  const at390 = await view()
  await shot(390)
  // The first load's calls, before the opened state reloads the page.
  const loadKeys = [...calls]
  const opened = []
  for (const w of OPENED.has(route) ? [1440, 390] : []) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.reload({ waitUntil: 'commit' })
    await clock.run(page, QUIET_MS)
    for (const sel of OPENED.get(route)) {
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
    if (shots) await page.screenshot({ path: `${shots}/${route.slice(1).replace(/\//g, '_') || 'home'}-${w}-open.png` })
  }
  await ctx.close()
  const repeats = loadKeys.filter((c, i) => c.startsWith('GET ') && loadKeys.indexOf(c) !== i)
  return { route, cls1440, vp1440: at1440.vp, vp390: at390.vp, longCode: at1440.longCode, opened, calls: loadKeys.length, callKeys: loadKeys, repeats: [...new Set(repeats)], misses: [...new Set(misses)], settled }
}

/** Every NAV_REGISTRY route: measured if it has a fixture, else listed as not measured. */
export async function checkPageLayout({ only = null, shots = null } = {}) {
  const nav = navEntries(readFileSync(join(ROOT, 'apps/admin/src/lib/navRegistry.ts'), 'utf8'))
  const routes = [...new Set(nav.map((e) => e.path))].filter((p) => !only || p === only)
  const shell = JSON.parse(readFileSync(join(FIXTURES, '_shell.json'), 'utf8'))
  const fixtureOf = (route) => {
    const f = join(FIXTURES, `${route.slice(1).replace(/\//g, '_') || 'home'}.json`)
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null
  }
  if (!existsSync(join(DIST, 'index.html'))) throw new Error(`No built console at ${DIST}. Run: pnpm --filter @mushi-mushi/admin build`)
  const { chromium } = await import('playwright')
  const { server, base } = await serveDist()
  const browser = await chromium.launch()
  const measured = []
  const notMeasured = []
  try {
    for (const route of routes) {
      const fx = fixtureOf(route)
      if (!fx) { notMeasured.push(route); continue }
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
    for (const o of m.opened) {
      const limit = o.w === 1440 ? LIMITS.vp1440 : LIMITS.vp390
      if (o.code.length) violations.push(`${m.route}: C3b opened at ${o.w}: ${o.code.length} visible code block(s) of ${o.code.join(', ')} lines (collapse past ${LIMITS.codeLines})`)
      if (o.vp > limit) violations.push(`${m.route}: opened at ${o.w}: ${o.vp} viewports (at most ${limit})`)
      if (o.sideways) violations.push(`${m.route}: opened at ${o.w}: scrolls sideways`)
    }
    if (m.longCode.length) violations.push(`${m.route}: C3b ${m.longCode.length} visible code block(s) of ${m.longCode.join(', ')} lines (collapse past ${LIMITS.codeLines})`)
    if (m.cls1440 > LIMITS.cls) violations.push(`${m.route}: C6 layout shift ${m.cls1440} on first load at 1440 (limit ${LIMITS.cls})`)
    if (m.calls > budget) violations.push(`${m.route}: C5 ${m.calls} API calls on first load (budget ${budget})`)
    if (!m.settled) violations.push(`${m.route}: C5 still asking for data after ${MAX_LOAD_MS / 1000} s`)
    if (m.repeats.length) violations.push(`${m.route}: C5 the same GET twice: ${m.repeats.join(', ')}`)
    if (m.misses.length) violations.push(`${m.route}: fixture has no answer for ${m.misses.join(', ')}`)
  }
  return { measured, notMeasured, violations }
}

/** Playwright's Chromium binary, or null when it is not installed. */
export async function chartAlignmentChromiumPath() {
  try {
    const { chromium } = await import('playwright')
    const exe = chromium.executablePath()
    return exe && existsSync(exe) ? exe : null
  } catch {
    return null
  }
}

/**
 * The rendered chart check. It runs only when Chromium is installed, so a
 * machine without that browser still gets the page-layout result.
 * Returns the vitest status, or 0 when the check is skipped.
 */
export async function runChartBrowserCheck() {
  const exe = await chartAlignmentChromiumPath()
  if (!exe) {
    console.log('chart alignment: Chromium is not installed, skipping the browser check')
    return 0
  }
  const r = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['--filter', '@mushi-mushi/admin', 'exec', 'vitest', 'run', 'src/components/charts/chartPlotAxisAlignment.test.tsx'],
    {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, MUSHI_ADMIN_BROWSER_TESTS: '1' },
    },
  )
  return r.status ?? 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // --json is the page-layout report. The chart check stays off that stream.
  const chartStatus = process.argv.includes('--json') ? 0 : await runChartBrowserCheck()
  const only = process.argv.includes('--route') ? process.argv[process.argv.indexOf('--route') + 1] : null
  const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null
  const r = await checkPageLayout({ only, shots })
  if (process.argv.includes('--json')) console.log(JSON.stringify(r))
  for (const m of r.measured) {
    // C5 counts API calls; MB-089's table turns them into database reads (paths without a count are named, not 0).
    const db = dbReadsFor(m.callKeys)
    console.log(`  ${m.route}: ${m.vp1440} vp at 1440, ${m.vp390} at 390, layout shift ${m.cls1440}, ${m.calls} calls${m.repeats.length ? `, ${m.repeats.length} repeated` : ''}${m.opened.map((o) => `; opened ${o.vp} vp at ${o.w}`).join('')}, ${db.reads} known DB reads${db.unknown.length ? ` (${db.unknown.length} calls not counted yet)` : ''}`)
    for (const l of m.late ?? []) console.log(`    late answers ${l.shuffle}: ${l.calls} calls, ${l.shellBatches} shell batch call(s)${l.extra.length ? `; not in the plain order: ${l.extra.join(', ')}` : ''}`)
  }
  console.log(`  not measured yet (${r.notMeasured.length}): ${NO_FIXTURE_REASON}`)
  for (const v of r.violations) console.error(`✗ ${v}`)
  if (r.violations.length) {
    console.error('\nOne job per view: a default view fits 2.5 viewports at 1440 and 4 at 390, shows no long code, and loads with a small, non-repeating set of calls.')
  }
  if (r.violations.length || chartStatus !== 0) process.exit(1)
  console.log(`✅ check-page-layout: ${r.measured.length} pages measured.`)
}
