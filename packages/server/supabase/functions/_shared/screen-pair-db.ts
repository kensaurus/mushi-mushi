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
  current_progress: { kind?: string; side?: string; head_sha?: string; pages?: Array<{ path?: string | null }> } | null
}

interface SurfaceRow {
  run_id: string
  path: string
  score: number | null
  score_confirm: number | null
  capture_hash: string | null
  facts: HealthFacts | null
}

/**
 * The fix's pair for this exact head, newest capture per side. Null when no
 * branch capture of this head exists (or it could not be read: never a pass,
 * the caller treats it as not captured).
 */
export async function screenPairFor(db: SupabaseClient, projectId: string, fixAttemptId: string, headSha: string): Promise<PairPage[] | null> {
  const { data: runs, error } = await db
    .from('ux_runs')
    .select('id, status, started_at, current_progress')
    .eq('project_id', projectId)
    .eq('kind', 'scorecard')
    .eq('current_progress->>kind', BRANCH_CAPTURE_KIND)
    .eq('current_progress->>fix_attempt_id', fixAttemptId)
    .eq('current_progress->>head_sha', headSha)
    .order('started_at', { ascending: false })
    .limit(10)
  if (error || !runs || runs.length === 0) return null
  const newest = (side: PairSideName) => (runs as RunRow[]).find((r) => r.current_progress?.side === side) ?? null
  const base = newest('base')
  const head = newest('head')
  const ids = [base?.id, head?.id].filter((x): x is string => !!x)
  const { data: rows, error: sErr } = await db
    .from('ux_surfaces')
    .select('run_id, path, score, score_confirm, capture_hash, facts')
    .in('run_id', ids)
    .limit(400)
  if (sErr) return null
  const surfaces = (rows ?? []) as SurfaceRow[]
  const planned = (head?.current_progress?.pages ?? base?.current_progress?.pages ?? []).map((p) => p.path ?? '/')
  const paths = [...new Set([...planned, ...surfaces.map((s) => s.path)])].slice(0, 60)
  const sideOf = (run: RunRow | null, path: string): PairSide | null => {
    if (!run || run.status === 'failed') return null
    const s = surfaces.find((x) => x.run_id === run.id && x.path === path)
    // A page this side did not capture is not compared (Not checked), never read as "stopped loading".
    if (!s) return null
    const health = pageHealth(s.facts ? { ...s.facts, path } : null)
    const judgments = [s.score, s.score_confirm].filter((v): v is number => typeof v === 'number').map(Number)
    return { judgments, shotHash: s.capture_hash, broken: health.broken, signInNeeded: health.signInNeeded }
  }
  return paths.map((path) => ({ path, base: sideOf(base, path), head: sideOf(head, path) }))
}
