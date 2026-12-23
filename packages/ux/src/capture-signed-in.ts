// SPDX-License-Identifier: MIT
/**
 * `mushi-ux capture --request-stdin --out <dir>`: a local worker's Screens
 * capture of a web app, signed in when the app has test accounts on.
 *
 * Two browsers, one after the other:
 *   1. Signing in (only with an account): a clean browser whose guard lets
 *      the app's own address, and a password sign-in to its auth service
 *      (`POST /auth/v1/token?grant_type=password`), be written to. Payments,
 *      third-party sign-in and public sign-up stay refused (guard.ts).
 *   2. The captures: a clean, read-only browser that starts from the cookies
 *      and storage step 1 left. No page capture can write to the app.
 *
 * Each page goes in `<dir>/pages/<page>/` as the scorecard writes it, with
 * the account's email and password replaced by placeholders in its facts;
 * `<dir>/build.json` says which address and build the pages show. Then the
 * worker runs `mushi-ux upload <dir> --platform web --source playwright`.
 *
 * Explore mode (ADR 0137) replaces the fixed list: after signing in it runs
 * discovery in the read-only browser (every known route loaded once first,
 * then the panels of the reached pages: deeper clicks, more kinds of control,
 * a not-found fingerprint, state and time budgets), photographs pages first
 * and then their states until the time box, each in a fresh context, and
 * writes `<dir>/coverage.json`: every route it tried and how it ended, and
 * every state with the click path that reached it.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright'
import { AUDIT_DEFAULT_ALLOW } from './audit.js'
import { gotoPatiently, openSession, settle, surfaceUrl, type BrowserSession } from './capture.js'
import type { CaptureRequest } from './capture-request.js'
import { discover, newDiscoverRecord } from './discover.js'
import { captureOrder, coverageFile, EXPLORE_TRIGGERS_PER_STATE, isDynamicRoute, stateUploadKey, underBase } from './explore-plan.js'
import { redact } from './fresh-eyes.js'
import { sourceRoutes, trimTrailingSlashes } from './routes.js'
import { capturePage, COMPARED_WAIT, readWebBuild, writeCapture, type PageCapture } from './scorecard.js'
import { secondLoad, type ComparedFacts } from './second-load.js'
import { SignInError, signIn } from './sign-in.js'
import { webBuild, type UploadBuild } from './build-info.js'

/** Password sign-in on a GoTrue-style auth service (Supabase and others), on top of the app's own address. */
const SIGN_IN_ALLOW = ['POST /auth/v1/token?grant_type=password', ...AUDIT_DEFAULT_ALLOW]

interface CaptureRunResult {
  taken: number
  total: number
  failed: Array<{ path: string; reason: string }>
  /** Explore mode: what the explorer found, and where coverage.json went. */
  explored?: { states: number; routes: number; photographed: number; coverage: string }
}

/**
 * Share of an explore run's minutes past which the route pass (every known
 * route loaded once, no clicks) loads nothing new; what it leaves goes to
 * panels. A run with fewer routes ends the pass sooner.
 */
const EXPLORE_ROUTES_SHARE_OF_BOX = 0.4
/** Share of an explore run's minutes spent mapping (routes, then panels); the rest photographs (pages first) and writes coverage.json. */
const EXPLORE_MAP_SHARE = 0.55
/** Share of the minutes past which no new picture starts, so coverage.json is always written in time. */
const EXPLORE_CAPTURE_SHARE = 0.92

/** Explore mode (ADR 0137): sign-in already done; map the app as the persona, photograph within the time box, write coverage.json. */
async function exploreAndCapture(req: CaptureRequest, out: string, session: BrowserSession, identity: { email: string; password: string } | null, progress: (m: string) => void, result: CaptureRunResult): Promise<void> {
  const started = Date.now()
  const total = req.budget.minutes * 60_000
  const base = trimTrailingSlashes(new URL(req.url).pathname)
  const record = newDiscoverRecord()
  // One app of the clone: the one whose routes match the pages asked for and the routes visitors reached (a monorepo's docs app is not this app).
  const fromCode: { routes: string[]; patterns: string[] } = req.sourceDir ? sourceRoutes(req.sourceDir, { knownPaths: [...req.pages.map((p) => p.path), ...req.visitorRoutes] }) : { routes: [], patterns: [] }
  const codeRoutes = fromCode.patterns
  progress(`exploring${req.persona ? ` as ${req.persona.label}` : ''}: at most ${req.budget.maxStates} states, ${req.budget.maxDepth} clicks deep, ${req.budget.minutes} minutes`)
  const surfaces = await discover(session, {
    baseUrl: req.url,
    startPaths: req.pages.map((p) => underBase(base, p.path)),
    // Code routes are app-relative (`/me`); the app may be served under a base path (`/glot-it`), so they are seeded under it.
    seeds: [
      ...fromCode.routes.map((p) => ({ path: underBase(base, p), origin: 'code' as const })),
      ...req.visitorRoutes.map((p) => ({ path: underBase(base, p), origin: 'visitor' as const })),
    ],
    scopePath: base || undefined,
    dedupe: 'route+main',
    maxDepth: req.budget.maxDepth,
    triggers: 'extended',
    notFound: true,
    maxPages: req.budget.maxStates,
    maxStatesPerPage: EXPLORE_TRIGGERS_PER_STATE,
    // Code routes with a parameter (`/reports/[id]`) are opened with an id from a link the app showed.
    routePatterns: codeRoutes.filter(isDynamicRoute).map((p) => underBase(base, p)),
    budget: { maxStates: req.budget.maxStates, deadline: started + total * EXPLORE_MAP_SHARE, routesDeadline: started + total * EXPLORE_ROUTES_SHARE_OF_BOX },
    viewport: req.viewport,
    dontClick: req.dontClick,
    record,
    onProgress: (m) => progress(redact(m, identity)),
  })
  const stopAt = started + total * EXPLORE_CAPTURE_SHARE
  const photographed = new Map<string, string>()
  const pagesTaken = new Set<string>()
  const ordered = captureOrder(surfaces)
  result.total = ordered.length
  progress(`${ordered.length} state(s) found; photographing pages first`)
  for (const s of ordered) {
    if (Date.now() >= stopAt) {
      progress(`time is up: ${ordered.length - photographed.size - result.failed.length} state(s) listed in coverage only`)
      break
    }
    const key = stateUploadKey(s.path, s.steps)
    // A state whose page could not be photographed is skipped: alone in its folder it would upload under the page's key.
    if (s.kind !== 'page' && !pagesTaken.has(s.path)) {
      progress(`skipped ${redact(s.label, identity)}: its page was not captured`)
      continue
    }
    const ctx = await session.freshContext()
    const page = await ctx.newPage()
    try {
      const cap = await capturePage(page, { baseUrl: req.url, path: s.path, steps: s.steps, key, label: s.label, viewport: req.viewport, ignore: session.ignore })
      writeCapture(out, { ...cap, facts: redact({ ...cap.facts, label: s.label.slice(0, 300) }, identity) })
      photographed.set(s.key, cap.facts.key)
      if (s.kind === 'page') pagesTaken.add(s.path)
      result.taken++
      progress(`captured ${redact(s.label, identity)}`)
    } catch (err) {
      const reason = String((err as Error).message ?? err).split('\n')[0]!.slice(0, 300)
      result.failed.push({ path: s.path, reason: redact(reason, identity) })
      progress(`could not capture ${redact(s.label, identity)}: ${redact(reason, identity)}`)
    } finally {
      await ctx.close()
    }
  }
  const file = coverageFile({
    persona: req.persona ? { id: req.persona.id, label: req.persona.label } : null,
    budget: req.budget,
    stoppedBy: record.stoppedBy,
    codeRoutes,
    sitemap: record.sitemap,
    routes: [...record.routes.values()],
    states: surfaces.map((s) => ({ path: s.path, surfaceKey: photographed.get(s.key) ?? null, label: redact(s.label, identity), kind: s.kind, steps: s.steps.map((x) => redact(x.label, identity)) })),
  })
  const where = join(out, 'coverage.json')
  writeFileSync(where, JSON.stringify(file, null, 2))
  result.explored = { states: surfaces.length, routes: file.routes.length, photographed: photographed.size, coverage: where }
}

/** Share of a compared capture's minutes past which no page is opened ahead any more. */
const OPEN_AHEAD_SHARE = 0.35
/**
 * Opening ahead only has to make the server build the page: it waits this long for the page to go quiet and
 * for its placeholders, not the 25 s a picture may take. With that wait 8 pages did not fit into the share
 * above, and the last page's first picture was also its first build (23 s, 2026-12-23).
 */
const OPEN_AHEAD_QUIET_MS = 2500
const OPEN_AHEAD_CONTENT_MS = 3000

/**
 * The named pages. A compared capture (`loads: 2`) opens each page once first, in a browser of its own so
 * the pictures start from the same storage as before, then takes all pages, then all pages again: two loads
 * of one page are then minutes apart, and a run that ends early has every page once before any page twice.
 * @internal Exported for tests.
 */
export async function capturePages(req: CaptureRequest, out: string, session: BrowserSession, identity: { email: string; password: string } | null, progress: (m: string) => void, result: CaptureRunResult): Promise<void> {
  const started = Date.now()
  const total = req.minutes === null ? Infinity : req.minutes * 60_000
  const late = (share = 1) => Date.now() - started >= total * share
  const inFreshPage = async <T>(use: (page: Page) => Promise<T>): Promise<T> => {
    const ctx = await session.freshContext()
    try {
      return await use(await ctx.newPage())
    } finally {
      await ctx.close()
    }
  }
  const take = (p: CaptureRequest['pages'][number]): Promise<PageCapture> =>
    inFreshPage((page) => capturePage(page, { baseUrl: req.url, path: p.path, label: p.label, viewport: req.viewport, ignore: session.ignore, linkKey: req.linkKey, ...(req.loads === 2 ? { wait: COMPARED_WAIT } : {}) }))
  const reasonOf = (err: unknown) => redact(String((err as Error).message ?? err).split('\n')[0]!.slice(0, 300), identity)
  const write = (c: PageCapture, facts: ComparedFacts) => writeCapture(out, { ...c, facts: redact(facts, identity) })

  if (req.loads === 2) {
    let ahead = 0
    for (const p of req.pages) {
      if (late(OPEN_AHEAD_SHARE)) break
      ahead++
      await inFreshPage(async (page) => {
        await page.setViewportSize(req.viewport)
        await gotoPatiently(page, surfaceUrl(req.url, p.path))
        await settle(page, 400, OPEN_AHEAD_QUIET_MS, OPEN_AHEAD_CONTENT_MS)
      }).catch(() => undefined)
    }
    progress(`opened ${ahead} of ${req.pages.length} pages once`)
  }
  const failures = new Map<string, string>()
  const first = new Map<string, { capture: PageCapture; facts: ComparedFacts }>()
  for (const p of req.pages) {
    if (late()) {
      result.failed.push({ path: p.path, reason: 'the time for this capture was used up' })
      continue
    }
    try {
      const capture = await take(p)
      // Written now, so a capture that is stopped still has it; "time" stands until the second load is there.
      const facts: ComparedFacts = { ...capture.facts, key: p.key, ...(req.commit ? { commit: req.commit } : {}), ...(req.loads === 2 ? { second: { missing: 'time' } } : {}) }
      write(capture, facts)
      first.set(p.key, { capture, facts })
      result.taken++
      progress(`captured ${p.path}`)
    } catch (err) {
      const reason = reasonOf(err)
      failures.set(p.key, reason)
      progress(`could not capture ${p.path}: ${reason}`)
    }
  }
  for (const p of req.loads === 2 ? req.pages : []) {
    if (late()) break
    const got = first.get(p.key)
    if (!got) {
      // Its first load failed: this one is its picture, and one of its two loads is missing.
      if (!failures.has(p.key)) continue
      await take(p).then((c) => {
        write(c, { ...c.facts, key: p.key, ...(req.commit ? { commit: req.commit } : {}), second: { missing: 'failed' } })
        failures.delete(p.key)
        result.taken++
        progress(`captured ${p.path} on its second load`)
      }, (err: unknown) => void failures.set(p.key, reasonOf(err)))
      continue
    }
    const second = await take(p).then((c) => secondLoad(c.facts), (err: unknown) => {
      progress(`second load of ${p.path} failed: ${reasonOf(err)}`)
      return { missing: 'failed' as const }
    })
    write(got.capture, { ...got.facts, second })
  }
  for (const p of req.pages) {
    const reason = failures.get(p.key)
    if (reason) result.failed.push({ path: p.path, reason })
  }
}

/** Take every page of the request into `out`. Throws SignInError when the account could not sign in. */
export async function runCaptureRequest(req: CaptureRequest, out: string, progress: (m: string) => void): Promise<CaptureRunResult> {
  mkdirSync(out, { recursive: true })
  const origin = new URL(req.url).origin
  const identity = req.account ? { email: req.account.email, password: req.account.password } : null

  let storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined
  if (req.account) {
    const signing = await openSession({ headless: true, allow: SIGN_IN_ALLOW, policy: { writes: 'same-origin', appOrigins: [origin] } })
    try {
      const page = await signing.context.newPage()
      await page.setViewportSize(req.viewport)
      progress('signing in with the test account')
      await signIn(page, req.url, req.account, signing.guard)
      storageState = await signing.context.storageState({ indexedDB: true })
      progress('signed in')
    } finally {
      await signing.close()
    }
  }

  // Explore may add the project's read-only POSTs (guard.ts parseReadAllowRules: named rpc/ functions, GraphQL without mutations).
  // Explore: one language for mapping and pictures (the persona's), so states found by name replay by the same name;
  // and the SDK's capture switch, so its widget never shows or prompts while the explorer clicks.
  const exploring = req.mode === 'explore'
  const session = await openSession({
    headless: true,
    allow: [...AUDIT_DEFAULT_ALLOW, ...(exploring ? req.allowRead : [])],
    storageState,
    ...(exploring && req.persona?.locale ? { locale: req.persona.locale } : {}),
    ...(exploring ? { captureMode: true } : {}),
  })
  const result: CaptureRunResult = { taken: 0, total: req.pages.length, failed: [] }
  let build: UploadBuild = webBuild({ url: req.url })
  try {
    await session.warmUp(req.url, [new URL(req.url).pathname])
    const probe = await session.context.newPage()
    try {
      await gotoPatiently(probe, req.url)
      await probe.waitForTimeout(1500)
      if (req.account && (await probe.locator('input[type="password"]:visible').count()) > 0) {
        throw new SignInError('the app showed its sign-in form again when the pages were opened: the session did not carry over.')
      }
      build = await readWebBuild(probe, req.url).catch(() => build)
    } finally {
      await probe.close()
    }
    if (req.mode === 'explore') await exploreAndCapture(req, out, session, identity, progress, result)
    else {
      progress(`${req.pages.length} page(s) to capture at ${req.viewport.width}x${req.viewport.height}`)
      await capturePages(req, out, session, identity, progress, result)
    }
  } finally {
    await session.close()
  }
  writeFileSync(join(out, 'build.json'), JSON.stringify({ ...build, envUrl: req.url, capturedAt: new Date().toISOString() }, null, 2))
  return result
}
