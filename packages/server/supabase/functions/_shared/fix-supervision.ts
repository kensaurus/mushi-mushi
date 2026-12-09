/**
 * FILE: packages/server/supabase/functions/_shared/fix-supervision.ts
 * PURPOSE: The supervision strip on the Fixes queue (ADR 0132, show only):
 *          over the last 30 days, how many AI fixes shipped without a person
 *          reading the diff, who decided each fix (ADR 0124's four kinds),
 *          how many shipped fixes regressed (ADR 0035's watch,
 *          `fix_attempts.regressed_at`), the share of shipped fixes a person
 *          made themselves, and the regression rate of AI fixes against those
 *          hand fixes. Read from `fix_decisions`, `fix_attention_events`,
 *          `fix_attempts` and `fix_merge_gates`; no new tables. Nothing reads
 *          it to merge, hold or dispatch.
 *
 * "A person fixed it themselves" (a hand fix): the shipped attempt's
 * `fix_attempts.agent` is `outside` (OUTSIDE_FIX_AGENT): a pull request a
 * person opened outside Mushi's agents that names the report, adopted by
 * outside-fix-pr.ts. Every other agent value (claude_code, cursor_cloud, mcp,
 * a local lane…) is an AI fix. Limits, stated rather than hidden:
 *   - adoption is behind the `outside_fix_pr_adopt` ring flag, so most apps
 *     read 0 hand fixes for now;
 *   - a "Copy fix prompt" PR is a person's PR, but their own AI editor may
 *     have written it;
 *   - a bug a person closed without a PR has no attempt and is not counted.
 *
 * Regression rate, per side: of the shipped fixes the regression watch
 * followed (a `fix_merge_gates` row with a merge, written when Mushi merged
 * it or a release shipped it), how many it flagged (`regressed_at`). A PR a
 * person merged on GitHub is not watched, so the rate's denominator is the
 * watched count, never the shipped count.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isReadRow } from './diff-read-gate.ts'
import type { DeciderKind } from './fix-decisions.ts'
import { OUTSIDE_FIX_AGENT } from './auto-decide.ts'

const SUPERVISION_DAYS = 30
const DAY_MS = 86_400_000
const ID_CHUNK = 100

/** One side of "AI fixes vs hand fixes". */
interface AuthorSide {
  /** Shipped fixes of this side in the window. */
  shipped: number
  /** Of those, how many the regression watch followed; null when it could not be read. */
  watched: number | null
  /** Of the watched, how many it flagged; null when it could not be read. */
  regressed: number | null
}

interface FixSupervision {
  days: number
  /** Fixes merged or folded in the window. */
  shipped: number
  /** Of those, how many no person read before the decision; null when attention could not be read. */
  shippedUnread: number | null
  /** Every decision in the window, by who made it. */
  byKind: Record<DeciderKind, number>
  /** Of the shipped fixes, how many the regression watch flagged; null when it could not be read. */
  regressed: number | null
  /** Shipped fixes by who made them (hand = agent `outside`); null when the attempts could not be read. */
  byAuthor: { hand: AuthorSide; ai: AuthorSide } | null
}

interface DecisionRow {
  fix_attempt_id: string
  decision: string
  decided_by_kind: string
  decided_at: string
}

interface AttentionRow {
  fix_attempt_id: string
  source: string
  actor_kind: string
  dwell_bucket: string | null
  state: string | null
  at: string
}

/** The shipped attempts' authors and watch, read for the "AI vs hand" numbers. */
interface AuthorRead {
  /** fix_attempts.agent and whether regressed_at is set, by attempt id. */
  attempts: ReadonlyMap<string, { agent: string | null; regressed: boolean }>
  /** Attempts with a merge row in fix_merge_gates; null when it could not be read. */
  watchedIds: ReadonlySet<string> | null
}

/** @internal Exported for tests. True for a person's own pull request (see the header); every other agent is AI. */
export function isHandFix(agent: string | null | undefined): boolean {
  return agent === OUTSIDE_FIX_AGENT
}

function sideOf(ids: readonly string[], read: AuthorRead): AuthorSide {
  if (!read.watchedIds) return { shipped: ids.length, watched: null, regressed: null }
  const watched = ids.filter((id) => read.watchedIds!.has(id))
  return { shipped: ids.length, watched: watched.length, regressed: watched.filter((id) => read.attempts.get(id)?.regressed === true).length }
}

/** Pure: the strip's numbers from the rows. */
export function summarizeSupervision(
  decisions: readonly DecisionRow[],
  attention: readonly AttentionRow[] | null,
  regressedIds: ReadonlySet<string> | null,
  authors: AuthorRead | null = null,
): FixSupervision {
  const byKind: Record<DeciderKind, number> = { person: 0, fold_agent: 0, mushi_policy: 0, external: 0 }
  const shipped = decisions.filter((d) => d.decision === 'merged' || d.decision === 'folded')
  for (const d of decisions) if (d.decided_by_kind in byKind) byKind[d.decided_by_kind as DeciderKind]++
  let shippedUnread: number | null = null
  if (attention) {
    const firstRead = new Map<string, number>()
    for (const r of attention) {
      if (!isReadRow(r)) continue
      const t = Date.parse(r.at)
      const prev = firstRead.get(r.fix_attempt_id)
      if (Number.isFinite(t) && (prev === undefined || t < prev)) firstRead.set(r.fix_attempt_id, t)
    }
    shippedUnread = shipped.filter((d) => {
      const read = firstRead.get(d.fix_attempt_id)
      return read === undefined || read > Date.parse(d.decided_at)
    }).length
  }
  const regressed = regressedIds ? shipped.filter((d) => regressedIds.has(d.fix_attempt_id)).length : null
  let byAuthor: FixSupervision['byAuthor'] = null
  if (authors) {
    // An attempt the read did not return (deleted since) belongs to neither side.
    const known = [...new Set(shipped.map((d) => d.fix_attempt_id))].filter((id) => authors.attempts.has(id))
    const hand = known.filter((id) => isHandFix(authors.attempts.get(id)!.agent))
    const ai = known.filter((id) => !isHandFix(authors.attempts.get(id)!.agent))
    byAuthor = { hand: sideOf(hand, authors), ai: sideOf(ai, authors) }
  }
  return { days: SUPERVISION_DAYS, shipped: shipped.length, shippedUnread, byKind, regressed, byAuthor }
}

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** Authors and watch of the shipped attempts, in id chunks (a URL with 2000 ids is too long). Null when the attempts could not be read. */
async function loadAuthors(db: SupabaseClient, ids: readonly string[]): Promise<AuthorRead | null> {
  const parts = chunk(ids, ID_CHUNK)
  const [attemptRes, watchRes] = await Promise.all([
    Promise.all(parts.map((part) => db.from('fix_attempts').select('id, agent, regressed_at').in('id', part))),
    Promise.all(parts.map((part) => db.from('fix_merge_gates').select('fix_attempt_id').in('fix_attempt_id', part).not('merge_sha', 'is', null))),
  ])
  if (attemptRes.some((r) => r.error)) return null
  const attempts = new Map<string, { agent: string | null; regressed: boolean }>()
  for (const r of attemptRes) {
    for (const row of (r.data ?? []) as Array<{ id: string; agent: string | null; regressed_at: string | null }>) {
      attempts.set(row.id, { agent: row.agent, regressed: row.regressed_at != null })
    }
  }
  const watchedIds = watchRes.some((r) => r.error)
    ? null
    : new Set(watchRes.flatMap((r) => ((r.data ?? []) as Array<{ fix_attempt_id: string }>).map((row) => row.fix_attempt_id)))
  return { attempts, watchedIds }
}

/** The strip for one app; null when the decisions cannot be read (before ADR 0124's migration). */
export async function loadFixSupervision(db: SupabaseClient, projectId: string, now = new Date()): Promise<FixSupervision | null> {
  const since = new Date(now.getTime() - SUPERVISION_DAYS * DAY_MS).toISOString()
  // Attention from before the window can still be the read that preceded a decision in it.
  const attentionSince = new Date(now.getTime() - 2 * SUPERVISION_DAYS * DAY_MS).toISOString()
  const [decisions, attention, regressed] = await Promise.all([
    db.from('fix_decisions').select('fix_attempt_id, decision, decided_by_kind, decided_at').eq('project_id', projectId).gte('decided_at', since).limit(2000),
    db.from('fix_attention_events').select('fix_attempt_id, source, actor_kind, dwell_bucket, state, at').eq('project_id', projectId).eq('actor_kind', 'person').gte('at', attentionSince).limit(5000),
    db.from('fix_attempts').select('id').eq('project_id', projectId).not('regressed_at', 'is', null).gte('regressed_at', since).limit(2000),
  ])
  if (decisions.error) return null
  const decisionRows = (decisions.data ?? []) as DecisionRow[]
  const shippedIds = [...new Set(decisionRows.filter((d) => d.decision === 'merged' || d.decision === 'folded').map((d) => d.fix_attempt_id))]
  const authors = await loadAuthors(db, shippedIds).catch(() => null)
  return summarizeSupervision(
    decisionRows,
    attention.error ? null : ((attention.data ?? []) as AttentionRow[]),
    regressed.error ? null : new Set(((regressed.data ?? []) as Array<{ id: string }>).map((r) => r.id)),
    authors,
  )
}
