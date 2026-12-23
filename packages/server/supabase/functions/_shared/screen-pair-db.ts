/**
 * FILE: packages/server/supabase/functions/_shared/screen-pair-db.ts
 * PURPOSE: Read a fix's own screen pair (ADR 0112): the two scorecard runs a
 *          local worker captured from the fix's merge-base and its head
 *          (`current_progress.kind = 'branch_capture'`, side base | head),
 *          matched to the exact head commit, never to a branch name or to
 *          another fix's run. Each page becomes a PairPage for screen-pair.ts.
 *
 *          `pageHealth` (pure) reads a captured page's facts: a page that did
 *          not load (an error page, a framework error, an empty body) or that
 *          shows a sign-in wall is not compared; the sandbox serves the app
 *          with no secrets and, by default, signed out.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { PageSignals } from './screen-loads.ts'
import type { PairPage, PairSide } from './screen-pair.ts'
import { parsePairwiseRecord } from './screen-pairwise.ts'
import { siteNotFound } from './site-not-found.ts'

export const BRANCH_CAPTURE_KIND = 'branch_capture'
export type PairSideName = 'base' | 'head'

interface HealthFacts {
  path?: string
  title?: string
  headings?: readonly string[]
  text?: string
  controls?: readonly string[]
  links?: ReadonlyArray<{ label: string; to: string }>
  overflowX?: boolean
  consoleErrors?: number
  httpStatus?: number
  errorTexts?: readonly string[]
  settleMs?: number | null
  stillLoading?: boolean
  axe?: { critical?: number; serious?: number; rules?: readonly string[] } | null
  /** The page's second load (mushi-ux second-load.ts). */
  second?: HealthFacts | { missing: 'failed' | 'time' }
}

/** Pure: the deterministic signals a capture measured, or null when its facts do not carry them (older uploads). */
export function pageSignals(facts: HealthFacts | null | undefined): PageSignals | null {
  if (!facts || typeof facts.overflowX !== 'boolean' || typeof facts.consoleErrors !== 'number') return null
  const axe = facts.axe ?? null
  return {
    overflowX: facts.overflowX,
    consoleErrors: facts.consoleErrors,
    ...(facts.errorTexts ? { errorTexts: facts.errorTexts } : {}),
    axeSerious: axe ? (axe.critical ?? 0) + (axe.serious ?? 0) : 0,
    axeRules: axe?.rules ? [...axe.rules] : [],
    ...(axe ? {} : { axeMissing: true }),
    controls: [...(facts.controls ?? [])],
    ...(Array.isArray(facts.links) ? { links: facts.links } : {}),
  }
}

/** mushi-ux gives up waiting for a page to stop changing after this long (scorecard.ts MAX_SETTLE_MS). */
const NEVER_SETTLED_MS = 15_000

/**
 * Pure: the pages of one side whose picture was taken before their own content
 * loaded: they never settled, and their words are exactly those of another page
 * of the same app, so only the shared menu was there.
 */
export function unfinishedPages(pages: ReadonlyArray<{ path: string; facts: HealthFacts | null }>): Set<string> {
  const byText = new Map<string, string[]>()
  for (const p of pages) {
    const text = (p.facts?.text ?? '').replace(/\s+/g, ' ').trim()
    if (text && typeof p.facts?.settleMs === 'number' && p.facts.settleMs >= NEVER_SETTLED_MS) byText.set(text, [...(byText.get(text) ?? []), p.path])
  }
  return new Set([...byText.values()].filter((paths) => paths.length > 1).flat())
}

/** Pure: the second load as the comparison reads it, whether either load never settled, and whether both ended still loading. */
export function pageLoads(facts: HealthFacts | null | undefined, path: string): Pick<PairSide, 'second' | 'neverSettled' | 'hangs'> {
  const second = facts?.second
  const measured = second && !('missing' in second) ? second : null
  const never = (f: HealthFacts | null | undefined) => typeof f?.settleMs === 'number' && f.settleMs >= NEVER_SETTLED_MS
  return {
    ...(never(facts) || never(measured) ? { neverSettled: true } : {}),
    ...(facts?.stillLoading && measured?.stillLoading ? { hangs: true } : {}),
    ...(second && 'missing' in second ? { second: { missing: second.missing } } : measured ? { second: { signals: pageSignals(measured), broken: pageHealth({ ...measured, path }).broken || pageNotFound(measured), ...(pageNotFound(measured) ? { notFound: true } : {}) } } : {}),
  }
}

/** How far back a page's own judge spread is read (repeat judgments of one picture). */
const SPREAD_DAYS = 60

const ERROR_PAGE = /\b(404|500|502|503|not found|page not found|internal server error|application error|failed to compile|cannot (get|read properties)|unhandled runtime error|something went wrong|missing (required )?(environment|env)|supabase(url| url) is required)\b/i
const SIGN_IN_WORDS = /\b(sign in|log in|login|sign-in|log-in)\b/i
const SIGN_IN_PATH = /\/(sign-?in|log-?in|auth)\b/i

/**
 * Pure: whether a captured page is usable for a comparison. Broken = it did
 * not render the app (error text in the title or a heading, or almost no text
 * and no control). Sign-in wall = it asks for a password while the page asked
 * for is not itself the sign-in page.
 */
export function pageHealth(facts: HealthFacts | null | undefined): { broken: boolean; signInNeeded: boolean } {
  if (!facts) return { broken: true, signInNeeded: false }
  const title = facts.title ?? ''
  const headings = facts.headings ?? []
  const text = (facts.text ?? '').trim()
  const controls = facts.controls ?? []
  const lead = [title, ...headings.slice(0, 3)].join(' \n ')
  const broken = ERROR_PAGE.test(lead) || (text.length < 20 && controls.length === 0)
  const passwordField = controls.some((c) => /password/i.test(c))
  const asksSignIn = passwordField && (SIGN_IN_WORDS.test(lead) || controls.some((c) => SIGN_IN_WORDS.test(c)))
  const isSignInPage = SIGN_IN_PATH.test(facts.path ?? '')
  return { broken, signInNeeded: !broken && asksSignIn && !isSignInPage }
}

/** Pure: the app has no page at this address: its status says so, or the page's own title or first heading does (a static host answers 200). */
export function pageNotFound(facts: HealthFacts | null | undefined): boolean {
  return !!facts && siteNotFound({ statusCode: facts.httpStatus, title: facts.title, headings: facts.headings })
}

export interface RunRow {
  id: string
  status: string
  started_at: string
  current_progress: { kind?: string; head_sha?: string; pages?: Array<{ path?: string | null }>; left_out?: { app?: string; paths?: string[]; changed?: boolean } | null } | null
}

interface SurfaceRow {
  path: string
  score: number | null
  score_confirm: number | null
  capture_hash: string | null
  facts: HealthFacts | null
  /** ADR 0122: the side-by-side judgments, on the head row; absent before its migration. */
  pairwise?: unknown
}

/** A branch capture stores both sides in one run: the page key is /__base__/<path> or /__head__/<path>. */
export function sidePageKey(side: PairSideName, path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  return `/__${side}__${p === '/' ? '' : p}`
}

/** Pure: the side and the real path of a stored branch-capture page key; null for any other key. */
export function splitSidePageKey(key: string): { side: PairSideName; path: string } | null {
  const m = /^\/__(base|head)__(\/.*)?$/.exec(key)
  return m ? { side: m[1] as PairSideName, path: m[2] || '/' } : null
}

/**
 * The fix's pair for this exact head: the newest branch capture of it, page
 * by page. Null when none exists (or it could not be read: never a pass,
 * the caller treats it as not captured).
 */
export async function screenPairFor(db: SupabaseClient, projectId: string, fixAttemptId: string, headSha: string): Promise<PairPage[] | null> {
  return screenPairOf(db, projectId, { key: 'fix_attempt_id', id: fixAttemptId }, headSha)
}

/** A pull request's pair for its Mushi check (ADR 0116), read the same way as a fix's. */
export async function prScreenPairFor(db: SupabaseClient, projectId: string, prCheckId: string, headSha: string): Promise<PairPage[] | null> {
  return screenPairOf(db, projectId, { key: 'pr_check_id', id: prCheckId }, headSha)
}

async function screenPairOf(db: SupabaseClient, projectId: string, subject: { key: 'fix_attempt_id' | 'pr_check_id'; id: string }, headSha: string): Promise<PairPage[] | null> {
  const { data: runs, error } = await db
    .from('ux_runs')
    .select('id, status, started_at, current_progress')
    .eq('project_id', projectId)
    .eq('kind', 'scorecard')
    .eq('current_progress->>kind', BRANCH_CAPTURE_KIND)
    .eq(`current_progress->>${subject.key}`, subject.id)
    .eq('current_progress->>head_sha', headSha)
    .order('started_at', { ascending: false })
    .limit(1)
  if (error || !runs || runs.length === 0) return null
  return screenPairOfRun(db, projectId, (runs as RunRow[])[0]!)
}

/** One branch-capture run's pair, page by page (the sweep that asks side-by-side looks reads a given run). */
export async function screenPairOfRun(db: SupabaseClient, projectId: string, run: RunRow): Promise<PairPage[] | null> {
  const planned = (run.current_progress?.pages ?? []).map((p) => (p.path ?? '/') || '/')
  // A failed capture compared nothing: every planned page is Not checked.
  const left = run.current_progress?.left_out
  const leftOut = (left?.paths ?? []).map((path): PairPage => ({ path, base: null, head: null, leftOut: { app: left?.app ?? '', changed: left?.changed === true } }))
  if (run.status === 'failed') return planned.map((path) => ({ path, base: null, head: null }))
  const read = async (columns: string) =>
    (await db.from('ux_surfaces').select(columns).eq('run_id', run.id).limit(400)) as unknown as { data: unknown[] | null; error: { code?: string } | null }
  let res = await read('path, score, score_confirm, capture_hash, facts, pairwise')
  // Before migration 20261206120000 the column is missing (42703): read the pair without it.
  if (res.error?.code === '42703') res = await read('path, score, score_confirm, capture_hash, facts')
  if (res.error) return null
  const rows = res.data
  const bySide = new Map<string, SurfaceRow>()
  for (const s of (rows ?? []) as SurfaceRow[]) {
    const k = splitSidePageKey(s.path)
    if (k) bySide.set(`${k.side} ${k.path}`, s)
  }
  const seen = [...bySide.keys()].map((k) => k.slice(5))
  const paths = [...new Set([...planned, ...seen])].slice(0, 60)
  const sideRows = (side: PairSideName) => paths.map((path) => ({ path, facts: bySide.get(`${side} ${path}`)?.facts ?? null }))
  const unfinished = { base: unfinishedPages(sideRows('base')), head: unfinishedPages(sideRows('head')) }
  const sideOf = (side: PairSideName, path: string): PairSide | null => {
    const s = bySide.get(`${side} ${path}`)
    // A page this side did not capture is not compared (Not checked), never read as "stopped loading".
    if (!s) return null
    const health = pageHealth(s.facts ? { ...s.facts, path } : null)
    const notFound = pageNotFound(s.facts)
    const judgments = [s.score, s.score_confirm].filter((v): v is number => typeof v === 'number').map(Number)
    return { judgments, shotHash: s.capture_hash, broken: health.broken || notFound, ...(notFound ? { notFound } : {}), signInNeeded: health.signInNeeded, ...(unfinished[side].has(path) ? { unfinished: true } : {}), signals: pageSignals(s.facts), ...pageLoads(s.facts, path) }
  }
  const spreads = await pageSpreads(db, projectId, paths, run.started_at)
  const opened = paths.map((path): PairPage => {
    // Only a page that has a side-by-side look carries one (absent = none asked; ADR 0122).
    const pairwise = parsePairwiseRecord(bySide.get(`head ${path}`)?.pairwise)
    return { path, base: sideOf('base', path), head: sideOf('head', path), spread: spreads.get(path) ?? null, ...(pairwise ? { pairwise } : {}) }
  })
  return [...opened, ...leftOut]
}

/**
 * Each page's measured judge spread: the largest gap between two judgments of one picture on this app
 * (score and its second look, ADR 0112) in earlier captures. A read that fails gives no spread (the run's
 * own repeat judgments still count), never a made-up one.
 */
async function pageSpreads(db: SupabaseClient, projectId: string, paths: readonly string[], before: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (paths.length === 0) return out
  const keys = paths.flatMap((p) => [sidePageKey('base', p), sidePageKey('head', p)])
  const since = new Date(Date.parse(before) - SPREAD_DAYS * 24 * 3600_000).toISOString()
  const { data, error } = await db
    .from('ux_surfaces')
    .select('path, score, score_confirm')
    .eq('project_id', projectId)
    .in('path', keys.slice(0, 120))
    .not('score_confirm', 'is', null)
    .gte('updated_at', since)
    .limit(500)
  if (error) return out
  for (const r of (data ?? []) as Array<{ path: string; score: number | null; score_confirm: number | null }>) {
    const k = splitSidePageKey(r.path)
    if (!k || typeof r.score !== 'number' || typeof r.score_confirm !== 'number') continue
    out.set(k.path, Math.max(out.get(k.path) ?? 0, Math.abs(r.score - r.score_confirm)))
  }
  return out
}
