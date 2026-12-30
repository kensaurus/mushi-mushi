// SPDX-License-Identifier: MIT
/**
 * `mushi-ux upload <dir>`: put screenshots any driver made into a UX scorecard
 * run (ADR 0073), so a native app's screens are scored on the same rubric,
 * probes and judge as a web page.
 *
 * Layout (the scorecard's own capture layout, as `--from-captures` reads it):
 *
 *   <dir>/pages/<screen>/settled.png      required (or early.png)
 *   <dir>/pages/<screen>/early.png        optional: the screen about 1 s in
 *   <dir>/pages/<screen>/facts.json       optional: any of the page facts
 *   <dir>/pages/<screen>/window.xml       optional: `adb exec-out uiautomator dump /dev/tty`
 *   <dir>/pages/<screen>/hierarchy.json   optional: `maestro hierarchy`
 *   <dir>/pages/<screen>/not-checked.txt  optional: why the capture did not check it (kept, never scored)
 *   <dir>/coverage.json                   optional: an explore capture's coverage map (ADR 0137), sent to
 *                                         POST /v1/ux/captures/:runId/coverage after the pictures
 *
 * Steps: read and check every screen (a real PNG, at most 8 MB), POST
 * /v1/ux/captures (one run, its scoring budget reserved), PUT each PNG to its
 * signed URL, then with `--score` score each screen on the server, group the
 * causes, close the run, and with `--file` file the top causes as reports.
 * Templates for Maestro, adb and the iOS simulator: docs/templates/ux-native/.
 */

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { nativeFacts, parseMaestroHierarchy, parseUiautomator, pngSize, screenPath, type NativeNode } from './native-facts.js'
import { attemptedLink, LOOKS_LIKE_HOME_NOTE, missedScreens, notReachedNote } from './missed-screen.js'
import { refuseLinksOut } from './links-out.js'
import { fileScorecard, settledShotHash, type ScorecardFileOutcome } from './scorecard.js'
import { scorecardPageKey, typicalScore, type UxCause, type UxPageFacts, type UxPageScore } from './scorecard-rubric.js'
import { consoleBaseUrl, SCREENSHOT_PUT_HEADERS, type SyncConfig } from './sync.js'
import { readBuild, type UploadBuild } from './build-info.js'

/** A file's size and first 32 bytes, read through one descriptor so both describe the same file. */
function sizeAndHead(file: string): { size: number; head: Uint8Array } {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(32)
    const n = readSync(fd, head, 0, 32, 0)
    return { size: fstatSync(fd).size, head: head.subarray(0, n) }
  } finally {
    closeSync(fd)
  }
}

export const UPLOAD_PLATFORMS = ['ios', 'android', 'flutter', 'react_native', 'capacitor', 'web', 'other'] as const
export type UploadPlatform = (typeof UPLOAD_PLATFORMS)[number]
/** Platforms whose pictures carry a phone's status bar and navigation bar (left out of the picture hash). */
const PHONE_PLATFORMS: ReadonlySet<UploadPlatform> = new Set(['ios', 'android', 'flutter', 'react_native', 'capacitor'])
export const UPLOAD_SOURCES = ['maestro', 'adb', 'simctl', 'sdk', 'playwright', 'other'] as const
export type UploadSource = (typeof UPLOAD_SOURCES)[number]

/** The server's caps (POST /v1/ux/captures): screens in one request. */
export const UPLOAD_MAX_PAGES = 60
/**
 * Screens in one check, sent in requests of UPLOAD_MAX_PAGES (the server's
 * UX_CAPTURES_MAX_RUN_PAGES; the console sends the same parts, 2026-12-04).
 */
export const UPLOAD_MAX_RUN_PAGES = 200
export const UPLOAD_MAX_PNG_BYTES = 8 * 1024 * 1024

export interface CapturedScreen {
  folder: string
  facts: UxPageFacts & { link?: string }
  shots: Array<'early' | 'settled'>
  /** Why this screen was not checked (its folder's not-checked.txt): its picture is kept, it is never scored. */
  notChecked?: string
  /** The capture did not reach this screen: the link it recorded, or null. Never scored. */
  missed?: { deepLink: string | null }
}

/** Next to a screen's settled.png: why the capture did not check it (a phone capture's link showed another screen, ADR 0113). @internal Exported for tests only. */
export const NOT_CHECKED_FILE = 'not-checked.txt'
/** The page note a not-checked screen closes with; the Screens page reads this prefix. @internal Exported for tests only. */
export const NOT_CHECKED_NOTE = 'Not checked: '

/**
 * The note a screen closes with when the check's AI budget ran out before its turn: the
 * server's UX_BUDGET_NOT_SCORED_NOTE, word for word (the Screens page reads it and offers
 * "Score the rest"). @internal Exported for tests only.
 */
export const BUDGET_NOT_SCORED_NOTE = 'Not scored: the AI budget held for this check covered '
/** Pure: the whole note, for `covered` screens scored before the budget ran out. @internal Exported for tests only. */
export function budgetNotScoredNote(covered: number): string {
  const n = Math.max(0, Math.floor(covered))
  return `${BUDGET_NOT_SCORED_NOTE}${n} screen${n === 1 ? '' : 's'}.`
}

/** @internal Exported for tests only. Pure: one plain line, at most 300 characters, or null. */
export function notCheckedReason(raw: string): string | null {
  const line = raw.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
  return line || null
}

/** Pure: the base/head pairs among these screens. A screen with no other side is left out. */
function pairs<T extends { key: string }>(screens: readonly T[]): Array<{ base: T; head: T }> {
  const byPath = new Map<string, { base?: T; head?: T }>()
  for (const s of screens) {
    const m = /^\/__(base|head)__(\/.*)?$/.exec(s.key)
    if (!m) continue
    const p = m[2] || '/'
    byPath.set(p, { ...byPath.get(p), [m[1] as 'base' | 'head']: s })
  }
  return [...byPath.values()].filter((e): e is { base: T; head: T } => !!e.base && !!e.head)
}

/** A version label and, right after it, its build time: "v1.4.0 (2026.12.14.1104)". */
const BUILD_TIME_RE = /\b(v(?:dev|\d[\w.+-]*) ?)\(\d{4}\.\d{2}\.\d{2}\.\d{4}\)/g

/**
 * @internal Exported for tests. Pure: the page facts the server's score cache
 * compares (scoreCacheInput in ux-score-cache.ts; score-cache-copies.test.ts
 * runs the same cases through both). It only decides an order here: whether a
 * score is reused stays the server's decision.
 */
export function scoredWords(f: UxPageFacts): string {
  const same = (t: string) => t.replace(BUILD_TIME_RE, '$1(0000.00.00.0000)')
  const axe = f.axe ? [f.axe.critical, f.axe.serious, [...f.axe.rules].sort()] : null
  return JSON.stringify([f.viewport.width, f.viewport.height, f.path, same(f.title), same(f.breadcrumb ?? ''), f.headings.map(same), same(f.text), f.controls.map(same), axe, f.overflowX, f.consoleErrors > 0])
}

/**
 * Pure: the "after" screens that show exactly
 * what their "before" shows, each with its before's key. Scored after it, they
 * reuse its score; scored beside it, both are paid for.
 */
function unchangedHeads(screens: ReadonlyArray<{ facts: UxPageFacts; hash: string | null }>): Map<string, string> {
  const same = pairs(screens.map((s) => ({ ...s, key: s.facts.key }))).filter((e) => e.base.hash && e.base.hash === e.head.hash && scoredWords(e.base.facts) === scoredWords(e.head.facts))
  return new Map(same.map((e) => [e.head.key, e.base.key]))
}

/**
 * @internal Exported for tests. Pure (ADR 0112): the keys of both sides of every base/head pair whose
 * settled pictures differ (or either side has no picture hash), in input
 * order. Keys look like /__base__/settings and /__head__/settings.
 */
export function changedPairKeys(screens: ReadonlyArray<{ key: string; hash: string | null }>): string[] {
  const out = new Set<string>()
  for (const e of pairs(screens)) {
    if (!e.base.hash || !e.head.hash || e.base.hash !== e.head.hash) {
      out.add(e.base.key)
      out.add(e.head.key)
    }
  }
  return screens.map((s) => s.key).filter((k) => out.has(k))
}

/** Read every screen under `<dir>/pages`; throws with a plain message on a screen that cannot be uploaded. */
export function readScreens(dir: string, opts: { scale?: number; phone?: boolean } = {}): CapturedScreen[] {
  const root = join(dir, 'pages')
  if (!existsSync(root)) throw new Error(`There is no folder ${root}. Put each screenshot at <dir>/pages/<screen name>/settled.png. Ready-made scripts for Android and iOS: https://github.com/kensaurus/mushi-mushi/tree/master/docs/templates/ux-native`)
  refuseLinksOut(dir)
  const out: CapturedScreen[] = []
  const nameKeys: string[] = []
  for (const name of readdirSync(root).sort()) {
    const folder = join(root, name)
    if (!statSync(folder).isDirectory()) continue
    const shots = (['early', 'settled'] as const).filter((s) => existsSync(join(folder, `${s}.png`)))
    if (!shots.length) continue
    let settledSize: { width: number; height: number } | null = null
    for (const s of shots) {
      const file = join(folder, `${s}.png`)
      const { size, head } = sizeAndHead(file)
      if (size > UPLOAD_MAX_PNG_BYTES) throw new Error(`${file} is ${(size / 1024 / 1024).toFixed(1)} MB; a screenshot may be at most 8 MB.`)
      const dims = pngSize(head)
      if (!dims) throw new Error(`${file} is not a PNG. (In Windows PowerShell 5.1, \`adb exec-out screencap -p > x.png\` corrupts it: run the template in bash or Git Bash.)`)
      if (s === 'settled' || !settledSize) settledSize = dims
    }
    let given: Partial<UxPageFacts> | null = null
    const factsFile = join(folder, 'facts.json')
    if (existsSync(factsFile)) {
      try {
        given = JSON.parse(readFileSync(factsFile, 'utf8')) as Partial<UxPageFacts>
      } catch {
        throw new Error(`${factsFile} is not valid JSON.`)
      }
    }
    let nodes: NativeNode[] | null = null
    if (existsSync(join(folder, 'window.xml'))) nodes = parseUiautomator(readFileSync(join(folder, 'window.xml'), 'utf8'))
    else if (existsSync(join(folder, 'hierarchy.json'))) nodes = parseMaestroHierarchy(readFileSync(join(folder, 'hierarchy.json'), 'utf8'))
    const facts = nativeFacts({ folder: name, given, nodes, png: settledSize, scale: opts.scale })
    const givenLink = given && typeof (given as { link?: unknown }).link === 'string' ? (given as { link: string }).link.trim() : ''
    if (givenLink) (facts as { link?: string }).link = givenLink.slice(0, 300)
    // The page's identity as the server keys it (as readCaptures does), so the upload URLs match.
    const notChecked = existsSync(join(folder, NOT_CHECKED_FILE)) ? notCheckedReason(readFileSync(join(folder, NOT_CHECKED_FILE), 'utf8')) : null
    out.push({ folder, facts: { ...facts, key: scorecardPageKey(facts.key) }, shots: [...shots], ...(notChecked ? { notChecked } : {}) })
    nameKeys.push(scorecardPageKey(typeof given?.key === 'string' && given.key ? given.key : screenPath(name)))
  }
  // Screens that share a path (a phone app whose facts.json says "/" on every screen) are keyed by their own names.
  const byPath = new Map<string, number>()
  for (const s of out) byPath.set(s.facts.key, (byPath.get(s.facts.key) ?? 0) + 1)
  out.forEach((s, i) => {
    if ((byPath.get(s.facts.key) ?? 0) > 1) s.facts = { ...s.facts, key: nameKeys[i]! }
  })
  if (!out.length) throw new Error(`No screenshots in ${root}: each screen needs a settled.png (or early.png).`)
  if (out.length > UPLOAD_MAX_RUN_PAGES) throw new Error(`${out.length} screens; one check takes at most ${UPLOAD_MAX_RUN_PAGES}. Split the folder.`)
  const keys = new Set<string>()
  for (const s of out) {
    if (keys.has(s.facts.key)) throw new Error(`Two screens have the key "${s.facts.key}". Give each its own name or facts.json key.`)
    keys.add(s.facts.key)
  }
  // A phone screen whose picture is the home screen did not open the page it was asked for, even
  // when the home screen has words (Cheezu 2026-12-07). `phone` from the upload's platform; else a
  // folder with the screen's dump. An app that never goes idle leaves no dump.
  const isPhone = (folder: string) => opts.phone ?? (existsSync(join(folder, 'window.xml')) || existsSync(join(folder, 'hierarchy.json')))
  const shots = out
    .filter((s) => !s.notChecked && isPhone(s.folder))
    .map((s) => ({ key: s.facts.key, label: s.facts.label, shotHash: settledShotHash(s.folder, true), deepLink: attemptedLink(s.facts, s.facts.key), text: s.facts.text, controls: s.facts.controls }))
  // Only a confirmed miss is decided here. A picture with no words to compare goes to the server,
  // which holds it without a model call until a person presses Score it anyway.
  const looksLikeHome = new Set<string>()
  for (const m of missedScreens(shots)) {
    const s = out.find((x) => x.facts.key === m.key)
    if (s && m.confirmed) s.missed = { deepLink: m.deepLink }
    else looksLikeHome.add(m.key)
  }
  // A low-text screen that is another screen's picture, and is not the home screen, stays the old
  // "same picture" note. It is not "didn't reach": nothing says which route opened.
  const same = samePictureAs(
    out
      .filter((s) => !s.notChecked && !s.missed && !looksLikeHome.has(s.facts.key) && isPhone(s.folder) && wordChars(s.facts) < MIN_WORD_CHARS)
      .map((s) => ({ key: s.facts.key, label: s.facts.label, hash: settledShotHash(s.folder, true) })),
  )
  for (const s of out) {
    const first = same.get(s.facts.key)
    if (first) s.notChecked = samePictureReason(first)
  }
  return out
}

/** Fewer characters than this of words and controls cannot tell two screens apart. */
const MIN_WORD_CHARS = 24

function wordChars(f: { text?: string; controls?: readonly string[] }): number {
  return (f.text ?? '').replace(/\s+/g, ' ').trim().length + (f.controls ?? []).join('').length
}

/** Pure: why a low-text screen was counted once with another. @internal Exported for tests only. */
export function samePictureReason(firstLabel: string): string {
  return `Same picture as ${firstLabel}: only the clock or system bars differ.`
}

function samePictureAs(screens: ReadonlyArray<{ key: string; label: string; hash: string | null }>): Map<string, string> {
  const firstByHash = new Map<string, string>()
  const out = new Map<string, string>()
  for (const s of [...screens].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (!s.hash) continue
    const first = firstByHash.get(s.hash)
    if (first !== undefined) out.set(s.key, first)
    else firstByHash.set(s.hash, s.label)
  }
  return out
}

interface ApiResult {
  ok: boolean
  status: number
  body: unknown
}

async function api(cfg: SyncConfig, path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<ApiResult> {
  const res = await fetchImpl(`${cfg.endpoint}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}`, 'X-Mushi-Api-Key': cfg.apiKey, 'X-Mushi-Project-Id': cfg.projectId, ...(init.headers ?? {}) },
  })
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }
}

/** The run's own budget is spent (the score route's 402 RUN_BUDGET_SPENT), not a failure worth a retry or a line each. */
function isBudgetSpent(r: ApiResult): boolean {
  return r.status === 402 && (r.body as { error?: { code?: string } } | null)?.error?.code === 'RUN_BUDGET_SPENT'
}

function apiError(r: ApiResult): string {
  const e = (r.body as { error?: { message?: string } } | null)?.error?.message
  return `the API answered ${r.status}${e ? `: ${e.slice(0, 300)}` : ''}`
}

export interface UploadOptions {
  dir: string
  platform: UploadPlatform
  device?: string
  source?: UploadSource
  /** What to call the app in prompts and on the run. */
  app?: string
  about?: string
  /** Pixels per point of the device, to record the viewport in points (default 1: pixels). */
  scale?: number
  /** WIDTHxHEIGHT for the run (default: the first screen's). */
  viewport?: string
  /** The most the run may spend on server scoring. */
  maxCostUsd?: number
  /** Score each screen on the server after the upload, group the causes and close the run. */
  score?: boolean
  /** With score: file the top causes as reports. */
  file?: boolean
  /**
   * ADR 0112, a fix's branch capture: for each base/head pair of screens
   * (keys /__base__<path> and /__head__<path>) whose settled pictures differ,
   * ask the judge once more on both sides, so a drop never rests on one
   * judgment. An unchanged picture keeps its cached score and is not asked.
   */
  confirmChanged?: boolean
  /** With file: show what would be filed. */
  dryRun?: boolean
  /** Which build the screens show; a field given here wins over `<dir>/build.json`. */
  build?: UploadBuild
  /** The CI's commit (GITHUB_SHA), used when neither the flags nor build.json name one. */
  ciCommit?: string
  concurrency?: number
  onProgress?: (msg: string) => void
  fetchImpl?: typeof fetch
}

export interface UploadResult {
  runId: string
  pages: number
  uploaded: number
  reservedUsd: number | null
  scored: number
  mean: number | null
  /** The median page score, a whole number (what the CLI prints). */
  typical: number | null
  causes: UxCause[]
  errors: string[]
  filed?: ScorecardFileOutcome
  consoleUrl: string
}

/** The largest coverage.json one upload sends (the server's cap, ux-capture-coverage.ts). */
const UPLOAD_MAX_COVERAGE_BYTES = 512 * 1024

/**
 * `<dir>/coverage.json` as the request body
 * (`{"coverage": …}`), nothing when there is none, or why it is not sent.
 */
function readCoverageFile(dir: string): { body: string | null; error: string | null } {
  const file = join(dir, 'coverage.json')
  if (!existsSync(file)) return { body: null, error: null }
  const { size } = sizeAndHead(file)
  if (size > UPLOAD_MAX_COVERAGE_BYTES) return { body: null, error: `coverage.json is ${Math.round(size / 1024)} KB; at most ${UPLOAD_MAX_COVERAGE_BYTES / 1024} KB is sent, so the coverage map was left out.` }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
    if (!parsed || parsed.version !== 1) return { body: null, error: 'coverage.json is not version 1, so the coverage map was left out.' }
    return { body: JSON.stringify({ coverage: parsed }), error: null }
  } catch {
    return { body: null, error: 'coverage.json is not valid JSON, so the coverage map was left out.' }
  }
}

/** Run `fn` over items, at most `n` at a time. */
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  const worker = async () => {
    while (i < items.length) await fn(items[i++]!)
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker))
}

/** @internal Exported for tests only. Pure: the parts a check is sent in, in order. */
export function uploadParts<T>(screens: readonly T[], size = UPLOAD_MAX_PAGES): T[][] {
  const out: T[][] = []
  for (let i = 0; i < screens.length; i += size) out.push(screens.slice(i, i + size))
  return out
}

export async function uploadCaptures(cfg: SyncConfig, opts: UploadOptions): Promise<UploadResult> {
  const progress = opts.onProgress ?? (() => {})
  const doFetch = opts.fetchImpl ?? fetch
  const phone = PHONE_PLATFORMS.has(opts.platform) ? true : undefined
  const screens = readScreens(opts.dir, { scale: opts.scale, phone })
  const build = readBuild(opts.dir, opts.build, opts.ciCommit)
  progress(`${screens.length} screen(s) to upload (${opts.platform}${opts.device ? `, ${opts.device}` : ''}${build.appVersion ? `, version ${build.appVersion}` : ', version not recorded'})`)
  const startedAt = new Date().toISOString()
  // One check, sent in parts of UPLOAD_MAX_PAGES: the first part opens it for every screen (its budget held for all), the rest add to it.
  const parts = uploadParts(screens)
  let runId = ''
  const d: { reservedUsd: number | null; uploads: Array<{ page: string; name: string; signedUrl: string }> } = { reservedUsd: null, uploads: [] }
  for (const [i, part] of parts.entries()) {
    const sent = await api(
      cfg,
      '/v1/ux/captures',
      {
        method: 'POST',
        body: JSON.stringify({
          ...(i > 0 ? { runId } : {}),
          platform: opts.platform,
          ...(opts.device ? { device: opts.device } : {}),
          ...(opts.source ? { source: opts.source } : {}),
          ...(opts.app ? { app: opts.app } : {}),
          ...(opts.viewport ? { viewport: opts.viewport } : {}),
          ...(opts.maxCostUsd !== undefined ? { maxCostUsd: opts.maxCostUsd } : {}),
          ...(i === 0 && parts.length > 1 ? { totalPages: screens.length } : {}),
          ...build,
          pages: part.map((s) => ({ facts: s.facts, shots: s.shots })),
        }),
      },
      doFetch,
    )
    const where = parts.length > 1 ? ` (part ${i + 1} of ${parts.length}${runId ? `, run ${runId}` : ''})` : ''
    if (!sent.ok) throw new Error(`The captures were not accepted${where}: ${apiError(sent)}`)
    const got = (sent.body as { data?: { runId: string; reservedUsd: number | null; uploads: Array<{ page: string; name: string; signedUrl: string }> } } | null)?.data
    if (!got?.runId) throw new Error(`The API returned no run id${where}.`)
    runId = got.runId
    if (i === 0) d.reservedUsd = got.reservedUsd ?? null
    d.uploads.push(...(got.uploads ?? []))
  }

  // Each shot to its signed URL.
  const byKey = new Map(screens.map((s) => [s.facts.key, s]))
  const shotNames = new Map<string, string[]>()
  let uploaded = 0
  for (const u of d.uploads ?? []) {
    const screen = byKey.get(u.page)
    // Never skip a screenshot quietly: the screen would be scored blind.
    if (!screen) throw new Error(`The API named a screen this upload does not have (${u.page.slice(0, 80)}). The run is ${runId}.`)
    const shot = u.name.endsWith('/early.png') ? 'early' : 'settled'
    const png = readFileSync(join(screen.folder, `${shot}.png`))
    const put = await doFetch(u.signedUrl, { method: 'PUT', headers: SCREENSHOT_PUT_HEADERS, body: new Uint8Array(png) })
    if (!put.ok) throw new Error(`Screenshot ${u.name} not uploaded: storage answered ${put.status}. Retry; the run is ${runId}.`)
    shotNames.set(u.page, [...(shotNames.get(u.page) ?? []), u.name])
    uploaded++
  }
  progress(`uploaded ${uploaded} screenshot(s) to run ${runId}`)
  const consoleUrl = `${consoleBaseUrl()}/ux-runs?view=scorecard&run=${runId}`
  const result: UploadResult = { runId, pages: screens.length, uploaded, reservedUsd: d.reservedUsd ?? null, scored: 0, mean: null, typical: null, causes: [], errors: [], consoleUrl }

  // An explore capture's coverage.json (ADR 0137): every route it tried and every state it found, into the same run.
  const coverage = readCoverageFile(opts.dir)
  if (coverage.error) result.errors.push(coverage.error)
  if (coverage.body) {
    const sent = await api(cfg, `/v1/ux/captures/${encodeURIComponent(runId)}/coverage`, { method: 'POST', body: coverage.body }, doFetch)
    if (sent.ok) progress(`sent the coverage map (${(sent.body as { data?: { rows?: number } } | null)?.data?.rows ?? '?'} route(s))`)
    else result.errors.push(`coverage: ${apiError(sent)}`)
  }
  if (!opts.score) return result

  // Score on the server: one model call a screen, on the run's reservation.
  const scores = new Map<string, UxPageScore>()
  const reached = new Map<string, string | null>()
  const lookalikes = new Set<string>()
  // A screen the capture did not check (its link showed another screen) keeps its picture and is never scored.
  const toScore = screens.filter((s) => !s.notChecked && !s.missed)
  if (toScore.length < screens.length) progress(`${screens.length - toScore.length} screen(s) not checked: kept with their picture, not scored`)
  const labels = toScore.map((s) => s.facts.label)
  // The run's budget ran out (402 RUN_BUDGET_SPENT): the screens after it are not sent, and close
  // with the budget's note instead of a raw 402 each (hhtp 2026-12-05: 21 refusals in a row).
  let budgetOut = false
  const budgetLeft = new Set<string>()
  // An unchanged "after" waits for its "before", whose score it then reuses. If the before got none, it is scored like any other.
  const waits = unchangedHeads(toScore.map((s) => ({ facts: s.facts, hash: settledShotHash(s.folder, phone) })))
  const scoreScreen = async (s: CapturedScreen) => {
    // A reused score costs nothing, so a spent budget does not stop it.
    if (budgetOut && !scores.has(waits.get(s.facts.key) ?? '')) {
      budgetLeft.add(s.facts.key)
      return
    }
    // The picture's hash: an unchanged screen keeps its score from the cache (ADR 0072) instead of a new, different sample.
    const shotHash = settledShotHash(s.folder, phone)
    const ask = () =>
      api(
        cfg,
        `/v1/admin/projects/${cfg.projectId}/ux-scorecard/${runId}/score`,
        {
          method: 'POST',
          body: JSON.stringify({ facts: s.facts, shots: shotNames.get(s.facts.key) ?? [], app: opts.app ?? 'this app', about: opts.about, other_pages: labels.filter((l) => l !== s.facts.label), ...(shotHash ? { shot_hash: shotHash } : {}) }),
        },
        doFetch,
      )
    let r = await ask()
    // One retry, except when the run's budget is spent (a retry cannot help).
    if (!r.ok && r.status !== 402) r = await ask()
    const data = (r.body as { data?: { score?: UxPageScore; notReached?: boolean; looksLikeHome?: boolean; deepLink?: string } } | null)?.data
    if (r.ok && data?.notReached) {
      reached.set(s.facts.key, typeof data.deepLink === 'string' && data.deepLink ? data.deepLink : null)
      progress(`${s.facts.key}: didn't reach this screen`)
      return
    }
    if (r.ok && data?.looksLikeHome) {
      lookalikes.add(s.facts.key)
      progress(`${s.facts.key}: looks like the launch screen, not scored. If it is a real screen, press Score it anyway on the Screen scores page`)
      return
    }
    const score = data?.score
    if (r.ok && score) {
      scores.set(s.facts.key, score)
      progress(`scored ${s.facts.key}: ${score.overall}/10`)
    } else if (isBudgetSpent(r)) {
      budgetOut = true
      budgetLeft.add(s.facts.key)
    } else {
      result.errors.push(`${s.facts.key}: ${apiError(r)}`)
      progress(`could not score ${s.facts.key}: ${apiError(r)}`)
    }
  }
  await pool(toScore.filter((s) => !waits.has(s.facts.key)), opts.concurrency ?? 3, scoreScreen)
  await pool(toScore.filter((s) => waits.has(s.facts.key)), opts.concurrency ?? 3, scoreScreen)
  if (budgetLeft.size) {
    const why = `${budgetLeft.size} screen(s) not scored: the AI budget held for this check covered ${scores.size}. Press Score the rest on the Screen scores page to review them.`
    result.errors.push(why)
    progress(why)
  }
  if (opts.confirmChanged) {
    const confirm = changedPairKeys(screens.map((s) => ({ key: s.facts.key, hash: settledShotHash(s.folder, phone) })))
    await pool(screens.filter((s) => confirm.includes(s.facts.key)), opts.concurrency ?? 3, async (s) => {
      const r = await api(
        cfg,
        `/v1/admin/projects/${cfg.projectId}/ux-scorecard/${runId}/score`,
        { method: 'POST', body: JSON.stringify({ facts: s.facts, shots: shotNames.get(s.facts.key) ?? [], app: opts.app ?? 'this app', about: opts.about, other_pages: labels.filter((l) => l !== s.facts.label), confirm: true }) },
        doFetch,
      )
      if (r.ok) progress(`second look at ${s.facts.key}: ${(r.body as { data?: { score?: UxPageScore } } | null)?.data?.score?.overall ?? '?'}/10`)
      else result.errors.push(`${s.facts.key} (second look): ${apiError(r)}`)
    })
  }
  const closePage = (s: CapturedScreen) => {
    const miss = s.missed ?? (reached.has(s.facts.key) ? { deepLink: reached.get(s.facts.key) ?? null } : undefined)
    const error = scores.has(s.facts.key) ? undefined : miss ? notReachedNote(miss.deepLink) : lookalikes.has(s.facts.key) ? LOOKS_LIKE_HOME_NOTE : s.notChecked ? `${NOT_CHECKED_NOTE}${s.notChecked}` : budgetLeft.has(s.facts.key) ? budgetNotScoredNote(scores.size) : 'Not scored.'
    return { facts: s.facts, score: scores.get(s.facts.key) ?? null, shots: shotNames.get(s.facts.key) ?? [], ...(error ? { error } : {}) }
  }
  result.scored = scores.size
  result.mean = scores.size ? Math.round(([...scores.values()].reduce((n, x) => n + x.overall, 0) / scores.size) * 10) / 10 : null
  result.typical = typicalScore([...scores.values()].map((x) => x.overall))
  const grouped = await api(cfg, `/v1/admin/projects/${cfg.projectId}/ux-scorecard/${runId}/group`, { method: 'POST', body: '{}' }, doFetch)
  if (grouped.ok) result.causes = ((grouped.body as { data?: { causes?: UxCause[] } } | null)?.data?.causes ?? []) as UxCause[]
  else result.errors.push(`grouping: ${apiError(grouped)}`)

  // Close the run (no start_url: a native run keeps the line the upload wrote); this releases its unused budget.
  const vp = opts.viewport ?? `${screens[0]!.facts.viewport.width}x${screens[0]!.facts.viewport.height}`
  const closed = await api(
    cfg,
    `/v1/admin/projects/${cfg.projectId}/ux-scorecard/${runId}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        status: 'done',
        viewport: vp,
        scored_by: 'server',
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        error: null,
        // A check sent in parts closes from the pages the server holds, and names the screens the
        // capture did not reach apart, so their note is stored before the pending pages are closed.
        ...(parts.length > 1
          ? { pages: [], fromSaved: true, notReached: screens.filter((s) => s.missed || reached.has(s.facts.key)).map((s) => ({ key: s.facts.key, deepLink: (s.missed ?? { deepLink: reached.get(s.facts.key) ?? null }).deepLink })) }
          : { pages: screens.map((s) => closePage(s)) }),
        causes: result.causes,
      }),
    },
    doFetch,
  )
  if (!closed.ok) result.errors.push(`closing the run: ${apiError(closed)}`)
  // A refused filing never fails an upload whose pages are already scored and closed: it is said, not thrown.
  if (opts.file) {
    try {
      result.filed = await fileScorecard(cfg, runId, { causes: result.causes, dryRun: opts.dryRun }, doFetch)
    } catch (err) {
      result.errors.push(`filing: ${(err as Error).message}`)
    }
  }
  return result
}
