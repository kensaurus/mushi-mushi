/**
 * FILE: packages/server/supabase/functions/_shared/diff-read-db.ts
 * PURPOSE: Whether a person read a fix's diff (ADR 0132): the one reader the
 *          merge gate (`gated-merge.ts`), the merge queue, the console's fix
 *          timeline and the Mushi check on folds share.
 *
 *          It reads `fix_attention_events` (ADR 0124) for the attempts, and
 *          when they hold no read of this head it reads the PR's reviews from
 *          GitHub (the App does not get review webhooks yet), records what it
 *          found, and decides again. A read of the table that fails is
 *          'unavailable' unless GitHub showed a person's review: never "read".
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  diffReadNeed,
  diffReadReason,
  diffReadRefusal,
  evidenceFromRows,
  foldMemberWords,
  isDiffReadDetail,
  needFromExpectation,
  batchMemberNeed,
  verifiedReadRefusal,
  type AttentionEvidenceRow,
  type DiffReadNeed,
  type DiffReadRefusal,
  type DiffReadStatus,
  type DiffReadVia,
} from './diff-read-gate.ts'
import { fetchPullReviews, recordAttention, reviewRowsFromList } from './fix-attention.ts'
import { mushiAppSlug } from './fix-decisions.ts'
import { fixAboutAreas } from './fix-about-db.ts'
import { fetchPullRequestFiles, type GithubRepoRef } from './github.ts'
import { mushiReportIds } from './release-ship.ts'
import { readVerifiedRead } from './verified-read.ts'

interface DiffReadEvidence {
  status: DiffReadStatus
  via: DiffReadVia | null
}

interface DiffReadQuery {
  projectId: string
  attemptIds: readonly string[]
  /** The head being merged; a read of another commit does not count. */
  headSha: string | null
  /**
   * Read the PR's reviews from GitHub when the table has no read (omit to read the table only).
   * `recheckMs`: a caller on a timer (the merge queue, Mushi check) skips GitHub for this long
   * after a read that found no person's review of this head; a person's click never sets it.
   */
  github?: { token: string; repo: string; prNumber: number; fetchFn?: typeof fetch; recheckMs?: number }
}

/** `repo#pr@head` → when a timer-driven caller may ask GitHub for its reviews again. Per warm worker. */
const reviewMissUntil = new Map<string, number>()
/** How long a timer-driven caller waits before asking GitHub again about a head with no person's review. */
export const REVIEW_RECHECK_MS = 5 * 60_000

export async function readDiffReadEvidence(db: SupabaseClient, q: DiffReadQuery): Promise<DiffReadEvidence> {
  const ids = [...new Set(q.attemptIds.filter(Boolean))]
  if (ids.length === 0 || !q.headSha) return { status: 'not_read', via: null }
  // A combined fix's other reports are viewed on their own attempts (ADR 0111): their views count for the lead's PR.
  try {
    const { data: members } = await db.from('fix_attempts').select('id').in('combined_into', ids).limit(50)
    for (const m of (members ?? []) as Array<{ id: string }>) if (!ids.includes(m.id)) ids.push(m.id)
  } catch {
    // Only the attempts named count.
  }
  let rows: AttentionEvidenceRow[] = []
  let unavailable = false
  try {
    const { data, error } = await db
      .from('fix_attention_events')
      .select('source, actor_kind, dwell_bucket, state, head_sha')
      .in('fix_attempt_id', ids)
      .eq('actor_kind', 'person')
      .eq('head_sha', q.headSha)
      .limit(200)
    if (error) unavailable = true
    else rows = (data ?? []) as AttentionEvidenceRow[]
  } catch {
    unavailable = true
  }
  const fromTable = evidenceFromRows(rows, q.headSha)
  if (fromTable) return { status: 'read', via: fromTable }

  const missKey = q.github ? `${q.github.repo.toLowerCase()}#${q.github.prNumber}@${q.headSha}` : ''
  if (q.github && !(q.github.recheckMs && (reviewMissUntil.get(missKey) ?? 0) > Date.now())) {
    const reviews = await fetchPullReviews(q.github.fetchFn ?? ((u, i) => fetch(u, i)), q.github.token, q.github.repo, q.github.prNumber)
    const found = reviewRowsFromList({ id: ids[0]!, project_id: q.projectId }, reviews, mushiAppSlug())
    if (found.length > 0 && !unavailable) await recordAttention(db, found)
    const fromGithub = evidenceFromRows(found, q.headSha)
    if (fromGithub) return { status: 'read', via: fromGithub }
    if (q.github.recheckMs) {
      if (reviewMissUntil.size > 500) reviewMissUntil.delete(reviewMissUntil.keys().next().value!)
      reviewMissUntil.set(missKey, Date.now() + q.github.recheckMs)
    }
  }
  return { status: unavailable ? 'unavailable' : 'not_read', via: null }
}

/**
 * The gate on one fix PR's head: read its live diff (an unreadable file list
 * counts as high risk), and when it needs a read, look for one. Null when it
 * may merge; otherwise the refusal every merge path returns.
 */
export async function diffReadGateForPr(
  db: SupabaseClient,
  input: {
    projectId: string
    token: string
    ref: GithubRepoRef
    prNumber: number
    attemptIds: readonly string[]
    headSha: string
    /** The PR's files when the caller already fetched them (the merge queue shares the quality gate's read). */
    files?: () => ReturnType<typeof fetchPullRequestFiles>
    /** A timer-driven caller (see `DiffReadQuery.github.recheckMs`). */
    recheckMs?: number
    /** Set to required when this head needs a person's read, read or not (R4-2: a console merge then needs proof). */
    needOut?: { required: boolean }
    /**
     * R4-2: a merge no person makes (merge queue, release train, verified merge). Only a person's
     * verified decision on this head counts (fix_verified_reads); views and reviews do not.
     */
    verifiedOnly?: boolean
  },
): Promise<DiffReadRefusal | null> {
  let listed: Awaited<ReturnType<typeof fetchPullRequestFiles>> = null
  try {
    listed = await (input.files ? input.files() : fetchPullRequestFiles(input.token, input.ref, input.prNumber, { maxPages: 3 }))
  } catch {
    listed = null
  }
  const need = diffReadNeed(listed?.files ?? [], listed?.complete === true, await fixAboutAreas(db, input.attemptIds))
  if (!need.required) return null
  if (input.needOut) input.needOut.required = true
  if (input.verifiedOnly) return verifiedReadRefusal(need, await verifiedReadOf(db, input.attemptIds, input.headSha))
  const evidence = await readDiffReadEvidence(db, {
    projectId: input.projectId,
    attemptIds: input.attemptIds,
    headSha: input.headSha,
    github: { token: input.token, repo: `${input.ref.owner}/${input.ref.repo}`, prNumber: input.prNumber, ...(input.recheckMs ? { recheckMs: input.recheckMs } : {}) },
  })
  return diffReadRefusal(need, evidence.status)
}

/** A verified read of this head on any of these attempts, a combined fix's other reports included (ADR 0111). */
async function verifiedReadOf(db: SupabaseClient, attemptIds: readonly string[], headSha: string): Promise<'read' | 'not_read' | 'unavailable'> {
  const ids = [...new Set(attemptIds.filter(Boolean))]
  if (ids.length === 0 || !headSha) return 'not_read'
  try {
    const { data: members } = await db.from('fix_attempts').select('id').in('combined_into', ids).limit(50)
    for (const m of (members ?? []) as Array<{ id: string }>) if (!ids.includes(m.id)) ids.push(m.id)
  } catch {
    // Only the attempts named count.
  }
  return readVerifiedRead(db, ids, headSha)
}

/** The detail a requeued row shows until the next queue run picks it up. */
export const REQUEUED_AFTER_READ = 'A person read the diff; it merges on the next queue run once its other checks pass.'

/**
 * A person just read a fix (ADR 0132): the merge queue rows this gate blocked go back to
 * `queued`, so the next run picks them up in their repo's turn instead of waiting for one of
 * the few blocked re-checks a run makes. A combined fix's other report counts for its lead's
 * row. Only rows blocked by this gate move; any other hold stays. Never throws; the count moved.
 */
export async function requeueAfterRead(db: SupabaseClient, attemptIds: readonly string[], now = new Date()): Promise<number> {
  try {
    const ids = [...new Set(attemptIds.filter(Boolean))]
    if (ids.length === 0) return 0
    const { data: leads } = await db.from('fix_attempts').select('combined_into').in('id', ids).not('combined_into', 'is', null)
    for (const l of (leads ?? []) as Array<{ combined_into: string | null }>) if (l.combined_into && !ids.includes(l.combined_into)) ids.push(l.combined_into)
    const { data, error } = await db.from('fix_merge_queue').select('id, detail').in('fix_attempt_id', ids).eq('state', 'blocked')
    if (error) return 0
    const rows = ((data ?? []) as Array<{ id: string; detail: string | null }>).filter((r) => isDiffReadDetail(r.detail))
    for (const r of rows) {
      await db.from('fix_merge_queue').update({ state: 'queued', detail: REQUEUED_AFTER_READ, updated_at: now.toISOString() }).eq('id', r.id).eq('state', 'blocked')
    }
    return rows.length
  } catch {
    return 0
  }
}

/** What the console's merge dialog shows (ADR 0132): additive `diff_read` on the fix timeline. */
interface DiffReadView {
  /** The stored expectation says this change needs a read. */
  required: boolean
  /** A person read this head's diff (console view of a minute or more, or a GitHub review). */
  read: boolean
  status: DiffReadStatus
  via: DiffReadVia | null
  areas: string[]
  /** The one next step, when it needs a read and has none. */
  reason: string | null
}

/**
 * The console's read: the need from the fix's stored expectation contract
 * (the merge gate itself reads the live diff), then the evidence. Null when
 * no contract is stored: the console then leaves the button alone and the
 * server's refusal speaks if the live diff needs a read.
 */
export async function loadDiffReadView(
  db: SupabaseClient,
  input: {
    projectId: string
    /** The fix the console shows first, then the attempt that owns the PR. */
    attemptIds: readonly string[]
    headSha: string | null
    /** A token and the PR, to read GitHub reviews when the table has none; null when GitHub cannot be reached. */
    github?: () => Promise<{ token: string; repo: string; prNumber: number } | null>
    /** The caller only reads the app: the merge queue's row stays as it is. */
    readOnly?: boolean
  },
): Promise<DiffReadView | null> {
  const owner = input.attemptIds[input.attemptIds.length - 1]
  if (!owner) return null
  const { data, error } = await db.from('fix_attempts').select('expectation, commit_sha').eq('id', owner).maybeSingle()
  const ownerRow = error ? null : (data as { expectation?: { risk?: unknown; riskAreas?: unknown } | null; commit_sha?: string | null } | null)
  const need = needFromExpectation(ownerRow?.expectation ?? null)
  if (!need) return null
  // The PR's head is the attempt that owns it (a combined fix's lead), not the report the console shows.
  const headSha = ownerRow?.commit_sha ?? input.headSha
  if (!need.required) return { required: false, read: false, status: 'not_read', via: null, areas: [], reason: null }
  let evidence = await readDiffReadEvidence(db, { projectId: input.projectId, attemptIds: input.attemptIds, headSha })
  if (evidence.status !== 'read' && input.github) {
    const gh = await input.github().catch(() => null)
    if (gh) evidence = await readDiffReadEvidence(db, { projectId: input.projectId, attemptIds: input.attemptIds, headSha, github: gh })
  }
  const read = evidence.status === 'read'
  // The read may have come from GitHub just now (no review webhooks yet): free the queue row too.
  if (read && !input.readOnly) await requeueAfterRead(db, input.attemptIds)
  return { required: true, read, status: evidence.status, via: evidence.via, areas: need.areas, reason: read ? null : diffReadReason(need) }
}

interface FoldMemberRow {
  id: string
  report_id: string
  pr_number: number | null
  commit_sha: string | null
  expectation?: unknown
  files_changed?: unknown
}

/**
 * The gate on a fold or release PR that lists Mushi fixes ("Mushi report:"
 * lines, ADR 0123): each member that needs a read needs its own, on the
 * member's own head. The need is diff-read-gate.ts batchMemberNeed (review r3
 * P0-2, lead 2026-12-10): the check's contract, else the member's own file list
 * (fixRisk; no list counts as high), else the fold's own diff, as before.
 */
export async function diffReadGateForFold(
  db: SupabaseClient,
  input: { projectId: string; token: string; ref: GithubRepoRef; prNumber: number; body: string | null | undefined; needOut?: { required: boolean } },
): Promise<DiffReadRefusal | null> {
  const ids = mushiReportIds(input.body).slice(0, 60)
  if (ids.length === 0) return null
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, report_id, pr_number, commit_sha, expectation, files_changed, created_at')
    .eq('project_id', input.projectId)
    .in('report_id', ids)
    .order('created_at', { ascending: false })
    .limit(300)
  if (error) {
    return diffReadRefusal({ required: true, areas: [] }, 'unavailable')
  }
  const byReport = new Map<string, FoldMemberRow>()
  for (const a of (data ?? []) as FoldMemberRow[]) {
    const seen = byReport.get(a.report_id)
    // The attempt this PR ships: its own PR, else the report's newest with a PR.
    if (!seen || (a.pr_number === input.prNumber && seen.pr_number !== input.prNumber) || (seen.pr_number == null && a.pr_number != null)) byReport.set(a.report_id, a)
  }
  let foldNeed: DiffReadNeed | null = null
  const foldWide = async (): Promise<DiffReadNeed> => {
    if (foldNeed) return foldNeed
    let listed: Awaited<ReturnType<typeof fetchPullRequestFiles>> = null
    try {
      listed = await fetchPullRequestFiles(input.token, input.ref, input.prNumber, { maxPages: 30 })
    } catch {
      listed = null
    }
    foldNeed = diffReadNeed(listed?.files ?? [], listed?.complete === true)
    return foldNeed
  }
  for (const id of ids) {
    const member = byReport.get(id)
    if (!member) continue
    const files = Array.isArray(member.files_changed) ? (member.files_changed as unknown[]).filter((f): f is string => typeof f === 'string') : null
    const exp = member.expectation as { risk?: unknown; riskAreas?: unknown; from?: unknown } | null
    // diff-read-gate.ts batchMemberNeed: the check's contract, else the member's own files (fixRisk; none
    // counts as high), else the fold's diff, as before. The fold's diff is read only when it can decide.
    const own = batchMemberNeed(exp, files, null)
    const checked = !!exp && exp.from !== 'file_list' && needFromExpectation(exp) !== null
    const need = own.required || checked ? own : batchMemberNeed(exp, files, await foldWide())
    if (!need.required) continue
    if (input.needOut) input.needOut.required = true
    const evidence = await readDiffReadEvidence(db, {
      projectId: input.projectId,
      attemptIds: [member.id],
      headSha: member.commit_sha,
      ...(member.pr_number ? { github: { token: input.token, repo: `${input.ref.owner}/${input.ref.repo}`, prNumber: member.pr_number } } : {}),
    })
    const refusal = diffReadRefusal(need, evidence.status)
    if (refusal) return { ...refusal, message: `${refusal.message} This pull request folds in ${foldMemberWords(id, need)}.` }
  }
  return null
}
