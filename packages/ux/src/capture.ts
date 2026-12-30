// SPDX-License-Identifier: MIT
/**
 * Browser sessions and screenshots. Every session goes through the write
 * guard (guard.ts) before any page opens.
 *
 * A session can reuse the persistent profile `mushi-ux login` created, so
 * captures see the signed-in app. The profile lives outside the repo and is
 * never named to the coding agent (ADR 0006).
 */

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { installGuard, isGuardNoise, type AllowRule, type GuardLog, type GuardPolicy } from './guard.js'
import { withBrowserInstall } from './browser-install.js'
import { ignoreList, ignoreStyle } from './ignore.js'
import { isFrameworkNoise, runProbes } from './probes.js'
import type { ProbeResult, ReplayStep, Surface, Viewport } from './types.js'

/** What a fresh context may differ in: a device's scale, touch, language and motion. */
interface FreshContextExtra {
  deviceScaleFactor?: number
  isMobile?: boolean
  hasTouch?: boolean
  locale?: string
  reducedMotion?: 'reduce'
}

export interface BrowserSession {
  /** Discovery browses here; app state it leaves behind stays here. */
  context: BrowserContext
  /**
   * A clean context for one capture: the cookies and storage the session
   * started with (a saved login included), the same guard and init scripts.
   * Captures share no client state, so a screen looks the same however many
   * other screens were visited before it (glot.it /words lost its empty
   * state after other screens wrote to localStorage, 2026-10-07).
   * `extra` is a persona's device, language and motion (fresh-eyes, ADR 0073);
   * never a User-Agent.
   */
  freshContext(extra?: FreshContextExtra): Promise<BrowserContext>
  /**
   * Visit each path once in the shared context, then seed every later capture
   * from the storage that leaves behind. A first-ever visit can sit on a boot
   * screen past the content wait (glot.it /chat: a skeleton on desktop, blank
   * on the phone, 2026-10-07), so captures start from a visited app, the same
   * one for every screen.
   */
  warmUp(baseUrl: string, paths: readonly string[]): Promise<void>
  guard: GuardLog
  /** Selectors hidden in screenshots and left out of every probe (ignore.ts). */
  ignore: readonly string[]
  close(): Promise<void>
}

export interface SessionOptions {
  /** Persistent profile directory from `mushi-ux login`, or `--profile-dir` (a cached, signed-in profile); omit for a clean browser. */
  profileDir?: string
  /**
   * Browser build to open it with. 'chrome' opens a profile Google Chrome
   * created (playwright-cli's cached profiles) with the installed Chrome; the
   * bundled Chromium is older and may refuse or rewrite such a profile.
   */
  channel?: 'chrome' | 'chromium'
  headless?: boolean
  /**
   * The caller ends its own work on Ctrl+C and closes this session. Without it Playwright's own handler closes
   * the browser and ends the process, before the run could tell the console that it stopped.
   */
  ownsCtrlC?: boolean
  allow?: readonly AllowRule[]
  /** Extra selectors to ignore on top of DEFAULT_IGNORE. */
  ignore?: readonly string[]
  /** Write policy (guard.ts). Default read-only; fresh-eyes runs may write to the app's own origins (ADR 0053). */
  policy?: GuardPolicy
  /** Cookies and storage a clean browser starts with (a sign-in done in another session); ignored with a profile. */
  storageState?: Awaited<ReturnType<BrowserContext['storageState']>>
  /**
   * The browser language of the session and every fresh context (a persona's,
   * ADR 0137), so states found in one language replay by the same names.
   * Ignored with a profile.
   */
  locale?: string
  /** Turn on the web SDK's capture switch in every page (packages/web capture-mode.ts): its widget stays hidden and runs no prompt. */
  captureMode?: boolean
}

/** The web SDK's capture switch, set before the app's scripts run (packages/web/src/capture-mode.ts). */
const CAPTURE_MODE_SCRIPT = `(() => { try { window.__MUSHI_CAPTURE__ = true; sessionStorage.setItem('mushi:capture', '1') } catch (e) {} })()`

/** Sums layout shifts not caused by input, from page start. */
const CLS_SCRIPT = `(() => {
  window.__mushiCls = 0
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__mushiCls += e.value
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {}
})()`

export async function openSession(opts: SessionOptions = {}): Promise<BrowserSession> {
  const headless = opts.headless ?? true
  let context: BrowserContext
  let closeBrowser: () => Promise<void>
  let closed: Promise<void> | null = null
  let browser: Browser
  // Playwright's docs say requests a Service Worker handles can bypass
  // context.route. Chromium on 1.61 routed them in a probe (Plan 021 §5), but
  // the guard must not depend on that: block Service Workers outright.
  const channel = { ...(opts.channel === 'chrome' ? { channel: 'chrome' as const } : {}), handleSIGINT: !opts.ownsCtrlC }
  if (opts.profileDir) {
    const profileDir = opts.profileDir
    context = await withBrowserInstall(() => chromium.launchPersistentContext(profileDir, { headless, serviceWorkers: 'block', ...channel }))
    // A persistent profile cannot spawn contexts: captures run in a second browser seeded from it.
    browser = await withBrowserInstall(() => chromium.launch({ headless, ...channel }))
    closeBrowser = async () => {
      await context.close()
      await browser.close()
    }
  } else {
    browser = await withBrowserInstall(() => chromium.launch({ headless, ...channel }))
    context = await browser.newContext({ serviceWorkers: 'block', ...(opts.locale ? { locale: opts.locale } : {}), ...(opts.storageState ? { storageState: opts.storageState } : {}) })
    closeBrowser = () => browser.close()
  }
  const guard = await installGuard(context, opts.allow ?? [], { blocked: [] }, opts.policy)
  await context.addInitScript({ content: CLS_SCRIPT })
  if (opts.captureMode) await context.addInitScript({ content: CAPTURE_MODE_SCRIPT })
  // The state every capture starts from; warmUp replaces it with a visited app.
  let seed = await context.storageState({ indexedDB: true })
  const warmUp = async (baseUrl: string, paths: readonly string[]) => {
    const page = await context.newPage()
    try {
      for (const p of paths) {
        await gotoPatiently(page, surfaceUrl(baseUrl, p)).catch(() => null)
        await settle(page).catch(() => undefined)
      }
    } finally {
      await page.close()
    }
    seed = await context.storageState({ indexedDB: true })
  }
  const freshContext = async (extra: FreshContextExtra = {}) => {
    const fresh = await browser.newContext({ ...(opts.locale && !opts.profileDir ? { locale: opts.locale } : {}), ...extra, serviceWorkers: 'block', storageState: seed })
    await installGuard(fresh, opts.allow ?? [], guard, opts.policy)
    await fresh.addInitScript({ content: CLS_SCRIPT })
    if (opts.captureMode) await fresh.addInitScript({ content: CAPTURE_MODE_SCRIPT })
    return fresh
  }
  return { context, freshContext, warmUp, guard, ignore: ignoreList(opts.ignore), close: () => (closed ??= closeBrowser()) }
}

/**
 * Wait for the network to go quiet and the DOM to stop changing, both
 * bounded. Apps that hold a socket or poll never reach "network idle", so
 * that wait is capped short and the DOM-quiet wait does the real work.
 * `contentMs` bounds the wait for spinners and skeletons to go (the
 * explorer's route pass waits less than a picture does).
 */
export async function settle(page: Page, quietMs = 400, maxMs = 5000, contentMs = 20_000): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: Math.min(maxMs, 2500) }).catch(() => {})
  await page
    .evaluate(
      ([quiet, max]) =>
        new Promise<void>((resolve) => {
          let timer = setTimeout(done, quiet)
          const stop = setTimeout(done, max)
          const mo = new MutationObserver(() => {
            clearTimeout(timer)
            timer = setTimeout(done, quiet)
          })
          mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
          function done() {
            mo.disconnect()
            clearTimeout(timer)
            clearTimeout(stop)
            resolve()
          }
        }),
      [quietMs, maxMs] as const,
    )
    .catch(() => {})
  await page.evaluate(() => document.fonts?.ready).catch(() => {})
  await waitForContent(page, contentMs)
}

/** @internal Exported for tests only. What a page shows that may mean "still loading", measured in the page. */
export interface LoadingMarks {
  viewport: { width: number; height: number }
  /** aria-busy, a progress bar or a spinner. */
  busy: Array<{ width: number; height: number }>
  /** Skeleton or shimmer classes, or a running animation named so. */
  skeletons: Array<{ width: number; height: number }>
  /** `.animate-pulse`, or a running animation named pulse, loading or placeholder: a skeleton block or a decorative dot. */
  pulses: Array<{ width: number; height: number }>
  textLength: number
}

/** An element both sides under this is a dot (a notification badge, a status light), never a loading placeholder. */
const DOT_PX = 16
/** A pulse on less of the screen than this is decoration: a pulsing skeleton block is bigger. */
const PULSE_MIN_VIEWPORT_SHARE = 0.005

/**
 * @internal Exported for tests only. Pure: whether the page has its content.
 * Spinners and progress bars always hold it. A skeleton holds it unless it is
 * a dot; a pulse holds it only when it is bigger than decoration (the console's
 * bell dot and brand dot pulse forever: every step waited the full cap,
 * 2026-10-28). Little text means the content has not arrived yet.
 */
export function contentReady(m: LoadingMarks): boolean {
  const dot = (e: { width: number; height: number }) => e.width < DOT_PX && e.height < DOT_PX
  const smallShare = Math.max(1, m.viewport.width * m.viewport.height) * PULSE_MIN_VIEWPORT_SHARE
  if (m.busy.length) return false
  if (m.skeletons.some((e) => !dot(e))) return false
  if (m.pulses.some((e) => !dot(e) && e.width * e.height >= smallShare)) return false
  return m.textLength > 40
}

/** How many content waits on a page ran into their cap. A capped wait is not the app's real time. */
const cappedWaits = new WeakMap<Page, number>()

/** Content waits on this page that hit their cap so far (a step compares before and after). */
export function contentWaitsCapped(page: Page): number {
  return cappedWaits.get(page) ?? 0
}

/**
 * In-page source: `placeholders()` gives the visible loading placeholders, marked by a class or an
 * attribute or only by their running animation (a page of grey boxes was taken for a finished page without
 * buttons, 2026-12-23). A shine on a button or link that has words is decoration, and never ends; so is a
 * dot. `bigPulse(el)` tells a pulsing block from decoration. One place for both waits: this file's before a
 * picture, and the scorecard's FACTS_SCRIPT.
 */
export const PLACEHOLDERS_SOURCE = `const isDot = (el) => { const r = el.getBoundingClientRect(); return r.width < ${DOT_PX} && r.height < ${DOT_PX} }
  const bigPulse = (el) => { const r = el.getBoundingClientRect(); return !isDot(el) && r.width * r.height >= Math.max(1, innerWidth * innerHeight) * ${PULSE_MIN_VIEWPORT_SHARE} }
  const placeholders = () => {
    const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
    const named = (document.getAnimations ? document.getAnimations() : []).map((a) => (/skeleton|shimmer/i.test(a.animationName || '') && a.effect ? a.effect.target : null))
    return [...new Set([...document.querySelectorAll('[class*="skeleton" i], [class*="shimmer" i], [data-skeleton]'), ...named])].filter((el) => {
      if (!el || !shown(el) || isDot(el)) return false
      const control = el.closest('button, a, [role="button"]')
      return !control || !(control.innerText || '').trim()
    })
  }`

/** @internal Exported for tests only. In-page: LoadingMarks. */
export const LOADING_MARKS_SCRIPT = `(() => {
  ${PLACEHOLDERS_SOURCE}
  const box = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' ? { width: r.width, height: r.height } : null
  }
  const boxes = (els) => [...els].map(box).filter(Boolean)
  const busy = boxes(document.querySelectorAll('[aria-busy="true"], [role="progressbar"], .animate-spin, .spinner, [class*="spinner" i]'))
  const pulsing = (document.getAnimations ? document.getAnimations() : []).filter((a) => /pulse|loading|placeholder/i.test(a.animationName || '') && !/skeleton|shimmer/i.test(a.animationName || '')).map((a) => a.effect && a.effect.target).filter(Boolean)
  const textLength = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().length
  return { viewport: { width: innerWidth, height: innerHeight }, busy, skeletons: boxes(placeholders()), pulses: boxes([...document.querySelectorAll('.animate-pulse'), ...pulsing]), textLength }
})()`

/**
 * Wait (up to `maxMs`) while the page shows a loading state: aria-busy, a
 * progress bar, or a spinning element covering most of the screen. An app
 * that boots behind a splash spinner was screenshotted as an empty page with
 * a spinner and "measured" as fine (glot.it /practice, 2026-10-06). Resolves
 * true when the content is there, false when the wait hit its cap (counted
 * in contentWaitsCapped).
 */
export async function waitForContent(page: Page, maxMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + maxMs
  for (;;) {
    if (page.isClosed()) return false
    const marks = await (page.evaluate(LOADING_MARKS_SCRIPT) as Promise<LoadingMarks>).catch(() => null)
    if (marks && contentReady(marks)) return true
    if (Date.now() >= deadline) {
      cappedWaits.set(page, contentWaitsCapped(page) + 1)
      return false
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

export async function replay(page: Page, steps: readonly ReplayStep[]): Promise<void> {
  for (const step of steps) {
    await page.locator(step.selector).first().click({ timeout: 5000 })
    await settle(page)
  }
}

export function surfaceUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl).toString()
}

/** A dev server compiling another route can hold a page for a minute; webpack often longer. */
const NAV_TIMEOUT_MS = 90_000

/** A navigation another navigation replaced, or one that ran out of time. */
const RETRY_NAV_RE = /timeout|ERR_ABORTED|interrupted by another navigation/i

/**
 * Navigate with a dev-server-sized timeout, and once more when the first try
 * times out (the route was compiling) or is replaced by the page's own reload
 * (a dev server's full reload after a slow compile). Playwright reports the
 * second case as ERR_ABORTED, or resolves to null with no error. Both cost
 * glot.it pages on 2026-10-06: home "could not load" under the 30 s default,
 * and /chat dropped with no message.
 */
export async function gotoPatiently(page: Page, url: string): Promise<Awaited<ReturnType<Page['goto']>>> {
  const go = () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS })
  try {
    return (await go()) ?? (await go())
  } catch (err) {
    if (!RETRY_NAV_RE.test((err as Error).message)) throw err
    return go()
  }
}

export interface Capture {
  png: Buffer
  probes: ProbeResult
}

/** Load one surface at one viewport and screenshot it, without the measurements: enough to see whether it moved. */
export async function photographSurface(session: BrowserSession, baseUrl: string, surface: Pick<Surface, 'path' | 'steps'>, viewport: Viewport): Promise<Buffer> {
  return withSurface(session, baseUrl, surface, viewport, async (_page, png) => png)
}

/** Load one surface at one viewport, screenshot it, and measure it. */
export async function captureSurface(session: BrowserSession, baseUrl: string, surface: Pick<Surface, 'path' | 'steps'>, viewport: Viewport): Promise<Capture> {
  return withSurface(session, baseUrl, surface, viewport, async (page, png, consoleErrors, status) => ({ png, probes: await runProbes(page, consoleErrors, session.ignore, status) }))
}

async function withSurface<T>(
  session: BrowserSession,
  baseUrl: string,
  surface: Pick<Surface, 'path' | 'steps'>,
  viewport: Viewport,
  use: (page: Page, png: Buffer, consoleErrors: string[], status: number | undefined) => Promise<T>,
): Promise<T> {
  const ctx = await session.freshContext()
  const page = await ctx.newPage()
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isGuardNoise(msg.text()) && !isFrameworkNoise(msg.text())) consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err.message).slice(0, 300)))
  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    const answer = await gotoPatiently(page, surfaceUrl(baseUrl, surface.path))
    await settle(page)
    await replay(page, surface.steps)
    const png = await page.screenshot({
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
      style: ignoreStyle(session.ignore) || undefined,
    })
    return await use(page, png, consoleErrors, answer?.status())
  } finally {
    await ctx.close()
  }
}
