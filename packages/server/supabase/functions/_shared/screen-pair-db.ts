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
import type { PairPage, PairSide } from './screen-pair.ts'

export const BRANCH_CAPTURE_KIND = 'branch_capture'
export type PairSideName = 'base' | 'head'

interface HealthFacts {
  path?: string
  title?: string
  headings?: readonly string[]
  text?: string
  controls?: readonly string[]
}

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

interface RunRow {
  id: string
  status: string
  started_at: string
  current_progress: { kind?: string; head_sha?: string; pages?: Array<{ path?: string | null }> } | null
}

interface SurfaceRow {
  path: string
  score: number | null
  score_confirm: number | null
  capture_hash: string | null
  facts: HealthFacts | null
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
  const run = (runs as RunRow[])[0]!
  const planned = (run.current_progress?.pages ?? []).map((p) => (p.path ?? '/') || '/')
  // A failed capture compared nothing: every planned page is Not checked.
  if (run.status === 'failed') return planned.map((path) => ({ path, base: null, head: null }))
  const { data: rows, error: sErr } = await db
    .from('ux_surfaces')
    .select('path, score, score_confirm, capture_hash, facts')
    .eq('run_id', run.id)
    .limit(400)
  if (sErr) return null
  const bySide = new Map<string, SurfaceRow>()
  for (const s of (rows ?? []) as SurfaceRow[]) {
    const k = splitSidePageKey(s.path)
    if (k) bySide.set(`${k.side} ${k.path}`, s)
  }
  const seen = [...bySide.keys()].map((k) => k.slice(5))
  const paths = [...new Set([...planned, ...seen])].slice(0, 60)
  const sideOf = (side: PairSideName, path: string): PairSide | null => {
    const s = bySide.get(`${side} ${path}`)
    // A page this side did not capture is not compared (Not checked), never read as "stopped loading".
    if (!s) return null
    const health = pageHealth(s.facts ? { ...s.facts, path } : null)
    const judgments = [s.score, s.score_confirm].filter((v): v is number => typeof v === 'number').map(Number)
    return { judgments, shotHash: s.capture_hash, broken: health.broken, signInNeeded: health.signInNeeded }
  }
  return paths.map((path) => ({ path, base: sideOf('base', path), head: sideOf('head', path) }))
}
