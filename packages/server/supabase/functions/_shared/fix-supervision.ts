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
 *
 * R4-2 (lead, on the owner's delegation, 2026-12-10): a console session is no evidence of a person;
 * an agent driving the owner's signed-in browser made four "Person" rejections on 2026-12-09.
 *   - Who decided: a console decision is a person's only when verified ('person_verified', a fresh
 *     passkey or authenticator proof). An unverified one ('console_unverified', or a pre-proof
 *     'console_session') counts as external and is also counted apart (`consoleUnverified`).
 *   - Read before the decision: a console view of a minute or more is something that agent can
 *     produce too, so it counts as a person's read only for a fix a verified person decided (its
 *     merge, fold or close, or its hold). A GitHub review counts as before.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isReadRow } from './diff-read-gate.ts'
import type { DeciderKind } from './fix-decisions.ts'
import { countsAsPerson, isUnverifiedConsole } from './person-proof.ts'
import { OUTSIDE_FIX_AGENT } from './auto-decide.ts'
import { isBugFix } from './upkeep-link.ts'
import { readRows } from './paged-read.ts'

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
  /**
   * Fixes shipped in the window: merged or folded by a decision, and (when the attempts are given)
   * every attempt whose change reached the default branch (fix_attempts.shipped_at), batch ships
   * included. Console walk r8 (2026-12-11, #2): 71 of mushi-mushi's 78 shipped fixes went out inside
   * a batch PR with no fix_decisions row, so the strip read "Shipped unread 7/7" beside Fixes ›
   * Shipped past a hold's "62 shipped past a hold".
   */
  shipped: number
  /** Of `shipped`, fixes that shipped with no merge or fold decision recorded (a batch ship, or a PR merged outside Mushi Mushi); absent when the attempts were not given. */
  noDecision?: number
  /** Of those, how many no person read before the decision; null when attention could not be read. */
  shippedUnread: number | null
  /** Every decision in the window, by who made it (an unverified console decision is external). */
  byKind: Record<DeciderKind, number>
  /** Of those, console decisions nobody proved (R4-2): recorded, never a person's. */
  consoleUnverified: number
  /** Of the shipped fixes, how many the regression watch flagged; null when it could not be read. */
  regressed: number | null
  /** Shipped fixes by who made them (hand = agent `outside`); null when the attempts could not be read. */
  byAuthor: { hand: AuthorSide; ai: AuthorSide } | null
}

interface DecisionRow {
  fix_attempt_id: string
  decision: string
  decided_by_kind: string
  /** How the kind was known; absent in rows read before R4-2 (then a person counts as before). */
  actor_evidence?: string | null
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
  /** R4-2: fixes a verified person decided; when given, a console view counts as a read only for these. */
  verifiedIds: ReadonlySet<string> | null = null,
  /** Attempts shipped in the window (r8 #2): one with no merge or fold decision ships at its shipped_at, unread unless read before. */
  shippedAttempts: ReadonlyArray<{ id: string; shipped_at: string | null }> | null = null,
): FixSupervision {
  const byKind: Record<DeciderKind, number> = { person: 0, agent: 0, fold_agent: 0, mushi_policy: 0, external: 0 }
  let consoleUnverified = 0
  let shipped: Array<{ fix_attempt_id: string; decided_at: string }> = decisions.filter((d) => d.decision === 'merged' || d.decision === 'folded')
  let noDecision: number | undefined
  if (shippedAttempts) {
    const at = new Map(shipped.map((d) => [d.fix_attempt_id, d.decided_at]))
    noDecision = 0
    for (const a of shippedAttempts) {
      if (at.has(a.id) || !a.shipped_at) continue
      at.set(a.id, a.shipped_at)
      noDecision++
    }
    shipped = [...at].map(([fix_attempt_id, decided_at]) => ({ fix_attempt_id, decided_at }))
  }
  for (const d of decisions) {
    if (!(d.decided_by_kind in byKind)) continue
    if (isUnverifiedConsole(d.actor_evidence)) consoleUnverified++
    // A person's decision without a person's evidence (the pre-proof console_session) is external.
    const kind = d.decided_by_kind === 'person' && d.actor_evidence !== undefined && !countsAsPerson(d.decided_by_kind, d.actor_evidence)
      ? 'external'
      : (d.decided_by_kind as DeciderKind)
    byKind[kind]++
  }
  let shippedUnread: number | null = null
  if (attention) {
    const firstRead = new Map<string, number>()
    for (const r of attention) {
      if (!isReadRow(r)) continue
      if (verifiedIds && r.source === 'console_view' && !verifiedIds.has(r.fix_attempt_id)) continue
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
  return { days: SUPERVISION_DAYS, shipped: shipped.length, ...(noDecision === undefined ? {} : { noDecision }), shippedUnread, byKind, consoleUnverified, regressed, byAuthor }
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
  const [decisions, attention, regressed, ships] = await Promise.all([
    readRows('fix_decisions', (count) => db.from('fix_decisions').select('fix_attempt_id, decision, decided_by_kind, actor_evidence, decided_at', { count }).eq('project_id', projectId).gte('decided_at', since)),
    readRows('fix_attention_events', (count) => db.from('fix_attention_events').select('fix_attempt_id, source, actor_kind, dwell_bucket, state, at', { count }).eq('project_id', projectId).eq('actor_kind', 'person').gte('at', attentionSince)),
    readRows('fix_attempts', (count) => db.from('fix_attempts').select('id', { count }).eq('project_id', projectId).not('regressed_at', 'is', null).gte('regressed_at', since)),
    readRows('fix_attempts', (count) => db.from('fix_attempts').select('id, shipped_at', { count }).eq('project_id', projectId).gte('shipped_at', since)),
  ])
  if (decisions.error) return null
  const allDecisions = (decisions.data ?? []) as DecisionRow[]
  const allShips = (ships.data ?? []) as Array<{ id: string; shipped_at: string | null }>
  const ids = [...new Set([...allDecisions.map((d) => d.fix_attempt_id), ...allShips.map((a) => a.id)])]
  const [authors, verifiedIds] = await Promise.all([
    loadAuthors(db, ids).catch(() => null),
    loadVerifiedIds(db, projectId, allDecisions),
  ])
  // The strip is about fixes of bugs.
  const bugFix = (id: string) => isBugFix({ agent: authors?.attempts.get(id)?.agent })
  const decisionRows = allDecisions.filter((d) => bugFix(d.fix_attempt_id))
  const shipRows = allShips.filter((a) => bugFix(a.id))
  return summarizeSupervision(
    decisionRows,
    // A failed read of the verified holds, or of the shipped fixes, is a failed read of the reads: never "read".
    attention.error || !verifiedIds || ships.error ? null : ((attention.data ?? []) as AttentionRow[]),
    regressed.error ? null : new Set(((regressed.data ?? []) as Array<{ id: string }>).map((r) => r.id)),
    authors,
    verifiedIds,
    ships.error ? null : shipRows,
  )
}

/**
 * R4-2: the fixes a verified person decided: a person_verified fix decision, or a person_verified
 * hold decision. Null when the holds could not be read (before migration 20261216150000 the table
 * is missing: no holds, so the decisions alone).
 */
export async function loadVerifiedIds(db: SupabaseClient, projectId: string, decisions: readonly DecisionRow[]): Promise<Set<string> | null> {
  const ids = new Set(decisions.filter((d) => d.actor_evidence === 'person_verified').map((d) => d.fix_attempt_id))
  const { data, error } = await readRows('fix_hold_decisions', (count) => db.from('fix_hold_decisions').select('fix_attempt_id', { count }).eq('project_id', projectId).eq('evidence', 'person_verified').in('outcome', ['fine', 'needs_fix']), { by: 'fix_attempt_id' })
  if (error) return error.code === '42P01' || error.code === 'PGRST205' ? ids : null
  for (const r of (data ?? []) as Array<{ fix_attempt_id: string }>) ids.add(r.fix_attempt_id)
  return ids
}
