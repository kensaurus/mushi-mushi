// SPDX-License-Identifier: MIT
/**
 * Capture every screen of a Capacitor (WebView) app on an Android emulator or
 * phone, in one command, for the Screen scores page (ADR 0073, ADR 0075 §11).
 *
 * For each route it opens the page inside the app, waits for it to settle,
 * reads the page's own words over the WebView's DevTools connection (title,
 * headings, visible text, buttons), and saves the device's real pixels
 * (`adb exec-out screencap -p`). A screen is kept once: the same picture
 * (sha256) or the same landing path after a redirect is reported as a
 * duplicate, never saved twice. The status-bar clock makes two shots of one
 * screen differ by a few bytes, which is why the landing path counts too.
 *
 *   ROUTES=./routes.json APP_ID=com.example.app.debug node capacitor-cdp-capture.mjs
 *
 * routes.json: [["home", "/"], ["settings", "/settings"], ["chat", "/chat?tab=all"]]
 *
 * Env:
 *   APP_ID        the app's package (a debug build: the WebView must allow debugging)
 *   ROUTES        the routes file (above)
 *   OUT           the capture folder (default ./captures)
 *   ANDROID_SERIAL the device, when more than one is connected
 *   ORIGIN        the app's WebView origin (default https://localhost, Capacitor's)
 *   SETTLE_MS     wait after each navigation (default 6500)
 *   ROUTE_SUFFIX  appended to each path, e.g. "/index.html" for a static export that
 *                 serves folders (default ""); a query string is kept after it
 *
 * Needs: adb on PATH, and `npm i -D playwright` in the folder you run it from
 * (Playwright attaches to the app's WebView; no browser is downloaded).
 * Then drop the OUT folder on the Screen scores page, or upload it:
 *   npx @mushi-mushi/ux upload ./captures --platform android --score
 *
 * Run it on your own machine or CI runner with an emulator: Mushi never drives
 * your device.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const APP_ID = process.env.APP_ID
const ROUTES = process.env.ROUTES
if (!APP_ID || !ROUTES) {
  console.error('Set APP_ID (the app package) and ROUTES (a JSON file of [name, path] pairs).')
  process.exit(2)
}
const OUT = process.env.OUT ?? './captures'
const ORIGIN = (process.env.ORIGIN ?? 'https://localhost').replace(/\/$/, '')
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 6500)
const SUFFIX = process.env.ROUTE_SUFFIX ?? ''
const SERIAL = process.env.ANDROID_SERIAL
const routes = JSON.parse(readFileSync(ROUTES, 'utf8'))
if (!Array.isArray(routes) || routes.some((r) => !Array.isArray(r) || r.length !== 2)) {
  console.error('ROUTES must be a JSON array of [name, path] pairs.')
  process.exit(2)
}
if (routes.length > 60) console.warn(`${routes.length} routes: one upload takes 60 screens; split the file.`)

const adbArgs = (args) => (SERIAL ? ['-s', SERIAL, ...args] : args)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const { _android: android } = await import('playwright')
const devices = await android.devices()
const device = SERIAL ? devices.find((d) => d.serial() === SERIAL) : devices[0]
if (!device) {
  console.error('No Android device. Start an emulator (or connect a phone) and check `adb devices`.')
  process.exit(2)
}
const webview = await device.webView({ pkg: APP_ID, timeout: 30_000 }).catch(() => null)
if (!webview) {
  console.error(`${APP_ID} has no debuggable WebView open. Install a debug build and open the app first.`)
  process.exit(2)
}
const page = await webview.page()

const bySha = new Map()
const byLanding = new Map()
const manifest = []
for (const [name, route] of routes) {
  const [path, query] = String(route).split('?')
  const url = `${ORIGIN}${path === '/' && SUFFIX ? '' : path.replace(/\/$/, '')}${SUFFIX}${query ? `?${query}` : ''}`
  await page.evaluate((u) => { location.href = u }, url).catch(() => {})
  await sleep(SETTLE_MS)
  const facts = await page
    .evaluate(() => {
      const vis = (el) => {
        const r = el.getBoundingClientRect()
        const s = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      }
      const main = document.querySelector('main') ?? document.body
      const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim()
      const landing = location.pathname.replace(/\/index\.html$/, '/').replace(/\/$/, '') + location.search
      return {
        landing: landing || '/',
        title: document.title,
        headings: [...main.querySelectorAll('h1,h2,h3')].filter(vis).map((h) => clean(h.textContent).slice(0, 200)).filter(Boolean).slice(0, 40),
        text: clean(main.innerText).slice(0, 4000),
        controls: [...main.querySelectorAll('button,a[href],[role=button],[role=tab]')].filter(vis).map((b) => clean(b.innerText || b.getAttribute('aria-label')).slice(0, 120)).filter(Boolean).slice(0, 120),
        viewport: { width: innerWidth, height: innerHeight },
        overflowX: document.documentElement.scrollWidth > innerWidth + 1,
      }
    })
    .catch(() => null)
  const landedOn = facts ? byLanding.get(facts.landing) : undefined
  if (landedOn) {
    manifest.push({ name, route, duplicateOf: landedOn, why: 'redirect', landing: facts.landing })
    console.log(`dup   ${name} -> ${facts.landing} (same as ${landedOn})`)
    continue
  }
  const png = execFileSync('adb', adbArgs(['exec-out', 'screencap', '-p']), { maxBuffer: 64 << 20 })
  const sha = createHash('sha256').update(png).digest('hex')
  if (bySha.has(sha)) {
    manifest.push({ name, route, duplicateOf: bySha.get(sha), why: 'same picture' })
    console.log(`dup   ${name} (same picture as ${bySha.get(sha)})`)
    continue
  }
  bySha.set(sha, name)
  if (facts) byLanding.set(facts.landing, name)
  const dir = join(OUT, 'pages', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settled.png'), png)
  if (facts) {
    const label = facts.headings[0] || name.replace(/[-_]+/g, ' ')
    writeFileSync(
      join(dir, 'facts.json'),
      JSON.stringify({ key: route.startsWith('/') ? route : `/${route}`, path: route.startsWith('/') ? route : `/${route}`, label, title: facts.title || label, headings: facts.headings, text: facts.text, controls: facts.controls, viewport: facts.viewport, overflowX: facts.overflowX }, null, 1),
    )
  }
  manifest.push({ name, route, landing: facts?.landing ?? null, bytes: png.length })
  console.log(`ok    ${name} ${route}${facts && facts.landing !== route ? ` -> ${facts.landing}` : ''}`)
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1))

// Which build the screens show, in build.json (the Screen scores page and `mushi-ux upload` read it):
// the installed app's versionName and versionCode, Android's version, the device model, and the
// OTA bundle the WebView runs when the app says (a <meta name="ota"> or window.__OTA_ID__, or OTA_ID).
const sh = (args) => {
  try {
    return execFileSync('adb', adbArgs(args), { encoding: 'utf8' }).replace(/\r/g, '').trim()
  } catch {
    return ''
  }
}
const pkg = sh(['shell', 'dumpsys', 'package', APP_ID])
const ota =
  process.env.OTA_ID ??
  (await page
    .evaluate(() => document.querySelector('meta[name="ota"]')?.getAttribute('content') ?? (typeof window.__OTA_ID__ === 'string' ? window.__OTA_ID__ : null))
    .catch(() => null))
const build = {
  capturedAt: new Date().toISOString(),
  appVersion: /versionName=(\S+)/.exec(pkg)?.[1],
  buildNumber: /versionCode=(\d+)/.exec(pkg)?.[1],
  otaId: ota || undefined,
  osVersion: sh(['shell', 'getprop', 'ro.build.version.release']) ? `Android ${sh(['shell', 'getprop', 'ro.build.version.release'])}` : undefined,
  deviceModel: sh(['shell', 'getprop', 'ro.product.model']) || undefined,
  commitSha: process.env.GITHUB_SHA || undefined,
}
writeFileSync(join(OUT, 'build.json'), JSON.stringify(build, null, 1))
console.log(`build: ${build.appVersion ?? 'version unknown'}${build.buildNumber ? ` (${build.buildNumber})` : ''}${build.otaId ? `, OTA ${build.otaId}` : ''}`)
const kept = manifest.filter((m) => !m.duplicateOf).length
console.log(`done: ${kept} screens in ${join(OUT, 'pages')}, ${manifest.length - kept} duplicates left out`)
process.exit(0)
