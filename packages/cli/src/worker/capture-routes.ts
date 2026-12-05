/**
 * FILE: packages/cli/src/worker/capture-routes.ts
 * PURPOSE: A phone capture of an app with no web view (React Native, Flutter,
 *          Kotlin) opens each screen by the app's own link (ADR 0113): the
 *          scheme the installed app answers, read from `dumpsys package`, and
 *          a route from Mushi's plan or the app's expo-router files. The
 *          parts with no I/O.
 *
 *          Live re-score 2026-12-04: yen-yen planned 25 screens and took 1
 *          ("no WebView devtools: only the launch screen is taken").
 *
 *          A link reaches `adb shell am start`, which runs in the device's
 *          shell, and a route can come from a page view an app user sent.
 *          So a scheme and each route segment are plain letters, digits and
 *          `._~-` only; anything else is never opened.
 */

/** The longest plan a capture takes (the server's plan holds at most 25 too). */
const CAPTURE_MAX_SCREENS = 25

/** Next to a screen's settled.png: why it was not checked. `mushi-ux upload` keeps the picture and never scores it. */
export const NOT_CHECKED_FILE = 'not-checked.txt'

const SCHEME_RE = /^[a-z][a-z0-9+.-]{0,40}$/
const SEGMENT_RE = /^[A-Za-z0-9._~-]{1,100}$/
/** Schemes every Android app may answer that never open one of its own screens. */
const NOT_APP_SCHEMES = new Set(['http', 'https', 'file', 'content', 'intent', 'market', 'mailto', 'tel', 'sms', 'smsto', 'geo', 'data', 'javascript', 'about', 'android-app', 'exp'])

/** Pure: the link schemes the installed app answers, from `adb shell dumpsys package <app>` (its intent filters). */
export function parseLinkSchemes(dumpsys: string): string[] {
  const out: string[] = []
  for (const m of dumpsys.matchAll(/^\s*Scheme: "([^"]{1,60})"\s*$/gm)) {
    const s = m[1]!.toLowerCase()
    if (SCHEME_RE.test(s) && !NOT_APP_SCHEMES.has(s) && !out.includes(s)) out.push(s)
  }
  return out
}

/**
 * Pure: the scheme to open screens with. Not Expo's development launcher
 * (`exp+…`), and not a sign-in return address (`com.googleusercontent.apps.…`,
 * `fb123…`). The app's own short scheme (`yenyen`) before its package name
 * (`app.yenyen`), which Expo also registers.
 */
export function pickLinkScheme(schemes: readonly string[]): string | null {
  const usable = schemes.filter((s) => SCHEME_RE.test(s) && !NOT_APP_SCHEMES.has(s) && !s.startsWith('exp+') && !s.startsWith('com.googleusercontent.') && !/^fb\d+$/.test(s) && !/^msauth/.test(s))
  return usable.find((s) => !s.includes('.')) ?? usable[0] ?? null
}

/**
 * Pure: the path a route opens at, or null when it cannot be opened by a link.
 * Expo Router groups (`(tabs)`) are not part of the address; a route with a
 * variable part (`[id]`, `[...rest]`) or a special file (`+not-found`,
 * `_layout`) has no address of its own.
 * @internal Exported for tests only.
 */
export function deepLinkPath(route: string): string | null {
  if (!route.startsWith('/')) return null
  const segs = route.split('/').filter(Boolean).filter((s) => !/^\([A-Za-z0-9._-]+\)$/.test(s))
  if (segs.some((s) => !SEGMENT_RE.test(s) || s.startsWith('+') || s.startsWith('_'))) return null
  return segs.join('/')
}

/** Pure: the link that opens a route ("yenyen://transactions"), or null. Only plain characters: it reaches the device's shell. */
export function deepLinkUrl(scheme: string, route: string): string | null {
  const path = deepLinkPath(route)
  return path === null || !SCHEME_RE.test(scheme) ? null : `${scheme}://${path}`
}

/** Where an Expo Router app keeps its screens, relative to the repo, in the order looked for. */
export const EXPO_ROUTER_DIRS = ['app', 'src/app'] as const
/** In a monorepo: apps/<name>/app or apps/<name>/src/app. */
export const EXPO_ROUTER_APP_PARENTS = ['apps'] as const

/**
 * Pure: the routes of an Expo Router `app/` folder, from its files' paths
 * relative to it ("(tabs)/accounts.tsx" → "/(tabs)/accounts"). Layouts,
 * special files, variable routes, web-only files and tests are left out.
 */
export function expoRouterRoutes(files: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of files) {
    const m = /^(.*)\.(tsx|ts|jsx|js)$/.exec(raw.replace(/\\/g, '/'))
    if (!m) continue
    const segs = m[1]!.split('/')
    let name = segs.pop()!
    if (/\.(web|test|spec|d)$/.test(name)) continue
    name = name.replace(/\.(android|ios|native)$/, '')
    if (name.startsWith('_') || name.startsWith('+') || name.includes('[')) continue
    if (segs.some((s) => s.startsWith('.') || s.startsWith('_') || s.startsWith('+') || s.includes('['))) continue
    if (name !== 'index') segs.push(name)
    const route = `/${segs.join('/')}`
    if (deepLinkPath(route) !== null && !out.includes(route)) out.push(route)
  }
  return out.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
}

/** Pure: a screen's name from its route ("/(tabs)/settings/appearance" → "Settings appearance"; the root → "Home"). @internal Exported for tests only. */
export function routeLabel(route: string): string {
  const path = deepLinkPath(route) ?? ''
  const words = path.split(/[/._~-]+/).filter(Boolean).join(' ')
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Home'
}

interface PlanPage {
  key: string
  path: string | null
  label: string
}

/**
 * Pure: Mushi's plan, then the app's own routes it did not name, up to
 * CAPTURE_MAX_SCREENS. Two routes that open at the same address are one
 * screen ("/(tabs)/accounts" and "/accounts").
 */
export function withAppRoutes<T extends PlanPage>(pages: readonly T[], routes: readonly string[], max = CAPTURE_MAX_SCREENS): Array<T | PlanPage> {
  const out: Array<T | PlanPage> = [...pages].slice(0, max)
  const seen = new Set(pages.map((p) => (p.path === null ? null : deepLinkPath(p.path))).filter((p): p is string => p !== null))
  for (const route of routes) {
    if (out.length >= max) break
    const path = deepLinkPath(route)
    if (path === null || seen.has(path)) continue
    seen.add(path)
    out.push({ key: route, path: route, label: routeLabel(route) })
  }
  return out
}

/**
 * Pure: what a screen says, from its `uiautomator dump` (the app's own nodes'
 * words and descriptions, in order). Two screens that say the same thing are
 * one screen: a link that opened as another screen (a sign-in or onboarding
 * gate) shows the same words. Null when the screen has no words to compare.
 */
export function screenSignature(xml: string, appId: string): string | null {
  const words: string[] = []
  for (const m of xml.matchAll(/<node\b([^>]*)>|<node\b([^>]*)\/>/g)) {
    const attrs = m[1] ?? m[2] ?? ''
    if (attr(attrs, 'package') !== appId) continue
    for (const a of ['text', 'content-desc']) {
      const v = attr(attrs, a)?.trim()
      if (v) words.push(v)
    }
  }
  return words.length ? words.join('\n') : null
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}="([^"]*)"`).exec(attrs)
  return m ? m[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null
}

/**
 * Why a screen that stayed blank was not captured (written to NOT_CHECKED_FILE: its picture
 * is kept, it is never scored). The console reads the first words ("Blank screen") and says
 * "Not captured: blank screen" (2026-12-05: 7 blank yen-yen screens were scored 3 and pulled
 * the typical score from 7 to 6).
 */
export const BLANK_SCREEN_REASON = 'Blank screen: the app drew no words or labels, even after a second wait.'

/** Pure: the app drew nothing readable (no words or labels of its own). A dump that failed (null) is unknown, not blank. */
export function isBlankScreen(xml: string | null, appId: string): boolean {
  return xml !== null && screenSignature(xml, appId) === null
}

/** Pure: why a screen that opened as another one was not checked (written to NOT_CHECKED_FILE). */
export function sameScreenReason(shownLabel: string): string {
  return `The app showed ${shownLabel} instead. It may need sign-in or onboarding first.`
}

/** A system dialog over the app: Android's "isn't responding" or "keeps stopping" box. */
export interface SystemDialog {
  /** Its title as the screen says it ("System UI isn't responding"). */
  title: string
  /** The button that clears it without closing anything that still works: Wait, else Close app; null = press Back. */
  tap: { x: number; y: number } | null
}

/** Android's ANR and crash dialog buttons (frameworks/base app_anr_dialog.xml, app_error_dialog.xml). */
const AERR_ID = /^android:id\/aerr_(wait|close|restart|app_info|report|mute)$/
const SYSTEM_PACKAGES = new Set(['android', 'com.android.systemui'])
const SYSTEM_DIALOG_WORDS = /(isn['\u2019]t responding|keeps stopping|has stopped|is not responding)/i

/**
 * Pure: the system dialog over the screen, from its `uiautomator dump`, or null
 * (2026-12-05: a cold emulator's "System UI isn't responding" was photographed
 * and scored as 25 yen-yen screens). Only the system's own nodes count: an app
 * that says "keeps stopping" in its own words is not a dialog.
 */
export function systemDialogIn(xml: string): SystemDialog | null {
  let found = false
  let title: string | null = null
  let wait: { x: number; y: number } | null = null
  let close: { x: number; y: number } | null = null
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const attrs = m[1] ?? ''
    const pkg = attr(attrs, 'package')
    if (!pkg || !SYSTEM_PACKAGES.has(pkg)) continue
    const id = attr(attrs, 'resource-id') ?? ''
    const text = attr(attrs, 'text')?.trim() ?? ''
    const btn = AERR_ID.exec(id)
    if (btn) {
      found = true
      if (btn[1] === 'wait') wait = centerOf(attr(attrs, 'bounds'))
      if (btn[1] === 'close') close = centerOf(attr(attrs, 'bounds'))
    }
    if (id === 'android:id/alertTitle' && text) title = text
    if (SYSTEM_DIALOG_WORDS.test(text)) {
      found = true
      title ??= text
    }
  }
  return found ? { title: (title ?? 'a system dialog').slice(0, 120), tap: wait ?? close } : null
}

/** Pure: the middle of a uiautomator `bounds="[x1,y1][x2,y2]"`, or null. */
function centerOf(bounds: string | null): { x: number; y: number } | null {
  const m = bounds ? /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(bounds) : null
  return m ? { x: Math.round((Number(m[1]) + Number(m[3])) / 2), y: Math.round((Number(m[2]) + Number(m[4])) / 2) } : null
}

/** Pure: the capture's message when a system dialog stayed over every screen, so none was photographed. */
export function systemDialogReason(title: string): string {
  return `A system dialog ("${title}") stayed over the app on every screen, so none was photographed. The emulator was too busy: try again when the computer is less loaded.`
}
