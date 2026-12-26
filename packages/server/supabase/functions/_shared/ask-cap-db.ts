/**
 * FILE: packages/server/supabase/functions/_shared/ask-cap-db.ts
 * PURPOSE: The per-source drafting floor and the ask cap (autofix-brakes.ts §7)
 *          against the database:
 *          how many fixes Mushi started on its own wait on a person now,
 *          across every app of the project's owner.
 *
 *          Lane claims poll, and Mushi's database is small: the count is read
 *          at most once a minute per owner per isolate, and only when a fix
 *          would otherwise be drafted. Each fix the cap lets through reserves
 *          a place in that cached count, so a burst inside the minute never
 *          drafts more than the cap. The cache can only be too high, never too
 *          low: it errs toward fewer drafts.
 *
 *          Reads fail closed (a count Mushi could not read is never "0
 *          waiting"), except fix_decisions missing before its migration: then
 *          no decision exists yet and every open PR counts.
 *
 *          A fix held back is written on its report once
 *          (custom_metadata.not_drafted), so the bug says why it has none.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { askCapFor, askExempt, countAiAsks, decideAskCap, decideSourceDraft, type AskRow, type BrakeVerdict, type DiagnosisReportRow } from './autofix-brakes.ts'
import { isOperatorUser } from './operator-gate.ts'
import { notDraftedOf, type NotDraftedWhy } from './not-drafted.ts'
import { withoutUpkeep } from './upkeep-link-db.ts'

/** How long one owner's count is reused in this isolate. */
const ASK_COUNT_TTL_MS = 60_000
const cache = new Map<string, { at: number; count: number }>()
/** A queued or running cloud job older than this no longer counts (a stuck job never holds the cap). */
const IN_FLIGHT_MAX_AGE_MS = 6 * 3600_000

/**
 * Only asks opened on or after this count (lead decision, option (c), 2026-12-06): the day the cap
 * started, so it never freezes an app on the backlog it had before.
 * @internal Exported for unit tests only.
 */
export const ASK_CAP_COUNTS_FROM = '2026-12-06T00:00:00Z'

/** Per app, reused for a minute: whose apps share the cap. Lanes poll; this saves a read a poll. */
const ownerCache = new Map<string, { at: number; owner: string | null }>()
/** Reports this isolate has already noted: lanes poll, and one note is enough. */
const noted = new Set<string>()

/** Columns of a report that askExempt and decideSourceDraft read. */
const ASK_REPORT_COLUMNS = 'id, source, proactive_trigger, custom_metadata, platform:environment->>platform'

type Db = Pick<SupabaseClient, 'from'>

/** askCapFor, for the operator's own apps only: a tenant's cap never moves. */
const capNow = (owner: string) => askCapFor(new Date(), isOperatorUser(owner) ? Deno.env.get('MUSHI_AI_ASK_CAP_OVERRIDE') : null)

/** Open AI asks across the owner's apps, or null when it could not be read. */
async function readAiAsks(db: Db, projectId: string): Promise<{ owner: string; count: number } | null> {
  const ownerId = await ownerOf(db, projectId)
  if (ownerId === undefined) return null
  const owner = ownerId || `project:${projectId}`
  const hit = cache.get(owner)
  if (hit && Date.now() - hit.at < ASK_COUNT_TTL_MS) return { owner, count: hit.count }
  let projectIds = [projectId]
  if (!owner.startsWith('project:')) {
    const { data: mine, error } = await db.from('projects').select('id').eq('owner_id', owner).limit(200)
    if (error) return null
    projectIds = [...new Set([projectId, ...((mine ?? []) as Array<{ id: string }>).map((p) => p.id)])]
  }
  const { data: open, error: oErr } = await db
    .from('fix_attempts')
    .select('id, report_id, agent, pr_url, pr_number, pr_state, merged_at, status')
    .in('project_id', projectIds)
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .gte('created_at', ASK_CAP_COUNTS_FROM)
    .limit(1000)
  if (oErr) return null
  const rows = await withoutUpkeep(db, (open ?? []) as Array<AskRow & { report_id: string; agent: string | null }>)
  // Fixes Mushi started on its own with no PR yet: cloud jobs it queued, and reports a lane picked itself.
  const since = new Date(Math.max(Date.now() - IN_FLIGHT_MAX_AGE_MS, Date.parse(ASK_CAP_COUNTS_FROM))).toISOString()
  const [jobs, claims] = await Promise.all([
    db.from('fix_dispatch_jobs').select('id, report_id').in('project_id', projectIds).in('status', ['queued', 'running']).is('pr_url', null).eq('dispatch_metadata->>trigger', 'automatic').gte('created_at', since).limit(200),
    db.from('work_claims').select('id, report_id').in('project_id', projectIds).eq('status', 'active').eq('from_queue', false).is('pr_url', null).gt('lease_until', new Date().toISOString()).gte('claimed_at', ASK_CAP_COUNTS_FROM).limit(200),
  ])
  if (jobs.error || claims.error) return null
  const inFlightRows = [
    ...((jobs.data ?? []) as Array<{ id: string; report_id: string }>).map((j) => ({ key: `job:${j.id}`, report_id: j.report_id })),
    ...((claims.data ?? []) as Array<{ id: string; report_id: string }>).map((c) => ({ key: `claim:${c.id}`, report_id: c.report_id })),
  ]
  const reportIds = [...new Set([...rows.map((r) => r.report_id), ...inFlightRows.map((f) => f.report_id)].filter(Boolean))]
  const reports = new Map<string, DiagnosisReportRow>()
  if (reportIds.length) {
    const { data, error } = await db.from('reports').select(ASK_REPORT_COLUMNS).in('id', reportIds.slice(0, 1000))
    if (error) return null
    for (const r of (data ?? []) as Array<DiagnosisReportRow & { id: string }>) reports.set(r.id, r)
  }
  const decided = new Set<string>()
  const ids = rows.map((r) => r.id).filter((id): id is string => typeof id === 'string')
  if (ids.length) {
    const { data, error } = await db.from('fix_decisions').select('fix_attempt_id').in('fix_attempt_id', ids.slice(0, 1000))
    // Before migration 20261207100000 the table is missing: no decision exists yet.
    if (error && (error as { code?: string }).code !== '42P01') return null
    for (const d of (data ?? []) as Array<{ fix_attempt_id: string }>) decided.add(d.fix_attempt_id)
  }
  const count = countAiAsks(
    rows.map((r) => ({ ...r, report: reports.get(r.report_id) ?? null })),
    decided,
    inFlightRows.map((f) => ({ key: f.key, report: reports.get(f.report_id) ?? null })),
  )
  cache.set(owner, { at: Date.now(), count })
  return { owner, count }
}

/**
 * Say once on each report why Mushi drafted no fix for it (not-drafted.ts). Only the metadata changes,
 * never the status. Best effort: a note that could not be stored never changes the verdict.
 */
async function noteNotDrafted(db: Db, projectId: string, reportIds: readonly string[], why: NotDraftedWhy): Promise<void> {
  const ids = reportIds.filter((id) => !noted.has(id)).slice(0, 50)
  if (ids.length === 0) return
  try {
    const { data, error } = await db.from('reports').select('id, custom_metadata, reopened_at').in('id', ids).eq('project_id', projectId)
    if (error) return
    const at = new Date().toISOString()
    await Promise.all(((data ?? []) as Array<{ id: string; custom_metadata?: Record<string, unknown> | null; reopened_at?: string | null }>).map(async (r) => {
      if (!notDraftedOf(r.custom_metadata?.not_drafted, r.reopened_at)) {
        const { error: upErr } = await db.from('reports').update({ custom_metadata: { ...(r.custom_metadata ?? {}), not_drafted: { why, at } } }).eq('id', r.id).eq('project_id', projectId)
        if (upErr) return
      }
      noted.add(r.id)
    }))
  } catch {
    // The verdict and its sentence stand without the note.
  }
}

/** The floor, then the cap, for one pull request's report. */
async function verdictFor(db: Db, projectId: string, report: DiagnosisReportRow, reportIds: readonly string[]): Promise<BrakeVerdict> {
  const floor = decideSourceDraft(report)
  if (!floor.allowed) {
    await noteNotDrafted(db, projectId, reportIds, 'source_floor')
    return floor
  }
  if (askExempt(report)) return { allowed: true }
  const asks = await readAiAsks(db, projectId)
  if (!asks) return { allowed: false, brake: 'ask_cap', reason: 'Mushi Mushi could not count the fixes waiting for your OK, so it writes no draft now; it tries again on the next run.' }
  const verdict = decideAskCap(asks.count, capNow(asks.owner))
  // Reserve this one's place, so the next draft inside the minute sees it.
  if (verdict.allowed) cache.set(asks.owner, { at: cache.get(asks.owner)?.at ?? Date.now(), count: asks.count + 1 })
  else await noteNotDrafted(db, projectId, reportIds, 'ask_cap')
  return verdict
}

/** The app's owner (whose apps share one cap), cached a minute per app; null = none, undefined = unreadable. */
async function ownerOf(db: Db, projectId: string): Promise<string | null | undefined> {
  const hit = ownerCache.get(projectId)
  if (hit && Date.now() - hit.at < ASK_COUNT_TTL_MS) return hit.owner
  const { data, error } = await db.from('projects').select('owner_id').eq('id', projectId).maybeSingle()
  if (error) return undefined
  const owner = (data as { owner_id?: string | null } | null)?.owner_id ?? null
  ownerCache.set(projectId, { at: Date.now(), owner })
  return owner
}

/**
 * The floor and the cap for one report Mushi would draft on its own (never a
 * person's "Fix it"). An allowed verdict reserves a place in the owner's
 * cached count.
 */
export async function askBrakeForReport(db: Db, projectId: string, reportId: string): Promise<BrakeVerdict> {
  const { data, error } = await db.from('reports').select(ASK_REPORT_COLUMNS).eq('id', reportId).eq('project_id', projectId).maybeSingle()
  if (error || !data) return { allowed: false, brake: 'ask_cap', reason: 'Mushi Mushi could not read the report, so it writes no draft now; it tries again on the next run.' }
  return verdictFor(db, projectId, data as DiagnosisReportRow, [reportId])
}

/**
 * The same for one pull request that fixes several reports: the floor for each, then the cap once (it
 * will be one ask), on a report the cap applies to. Checked one by one, three reports would reserve
 * three places and refuse themselves.
 */
export async function askBrakeForReports(db: Db, projectId: string, reportIds: readonly string[]): Promise<BrakeVerdict> {
  if (reportIds.length === 1) return askBrakeForReport(db, projectId, reportIds[0]!)
  const { data, error } = await db.from('reports').select(ASK_REPORT_COLUMNS).in('id', reportIds as string[]).eq('project_id', projectId)
  const reports = (data ?? []) as unknown as Array<DiagnosisReportRow & { id: string }>
  if (error || reports.length < reportIds.length) return { allowed: false, brake: 'ask_cap', reason: 'Mushi Mushi could not read the reports, so it writes no draft now; it tries again on the next run.' }
  for (const r of reports) {
    const floor = decideSourceDraft(r)
    if (floor.allowed) continue
    await noteNotDrafted(db, projectId, [r.id], 'source_floor')
    return floor
  }
  const capped = reports.find((r) => !askExempt(r))
  return capped ? verdictFor(db, projectId, capped, reportIds) : { allowed: true }
}

/**
 * A lane's own picks (ranked open reports, never its queue): which the floor
 * or the cap hold, and the one sentence the claim answers when nothing else is
 * free. Each held report is noted once (lanes poll). `started()` reserves the place once a held
 * kind of pick (not a person's or security report) is actually claimed.
 */
export async function askCapForLane(
  db: Db,
  projectId: string,
  picks: ReadonlyArray<DiagnosisReportRow & { id: string }>,
): Promise<{ held: Set<string>; reason: string | null; started: (r: DiagnosisReportRow) => void }> {
  const none = { held: new Set<string>(), reason: null, started: () => {} }
  if (picks.length === 0) return none
  const held = new Set<string>()
  let reason: string | null = null
  const rest: Array<DiagnosisReportRow & { id: string }> = []
  for (const r of picks) {
    const floor = decideSourceDraft(r)
    if (!floor.allowed) {
      held.add(r.id)
      reason ??= floor.reason
    } else if (!askExempt(r)) rest.push(r)
  }
  if (held.size > 0) await noteNotDrafted(db, projectId, [...held], 'source_floor')
  if (rest.length === 0) return { ...none, held, reason }
  const asks = await readAiAsks(db, projectId)
  const cap = asks ? decideAskCap(asks.count, capNow(asks.owner)) : null
  if (!asks || (cap && !cap.allowed)) {
    for (const r of rest) held.add(r.id)
    if (cap) await noteNotDrafted(db, projectId, rest.map((r) => r.id), 'ask_cap')
    // The cap is the reason a person can act on: it comes before a floor sentence.
    reason = cap && !cap.allowed ? cap.reason : 'Mushi Mushi could not count the fixes waiting for your OK, so it writes no draft now; it tries again on the next claim.'
    return { ...none, held, reason }
  }
  const started = (r: DiagnosisReportRow) => {
    if (askExempt(r)) return
    const now = cache.get(asks.owner)
    cache.set(asks.owner, { at: now?.at ?? Date.now(), count: (now?.count ?? asks.count) + 1 })
  }
  return { held, reason, started }
}

/** @internal Tests only: forget cached counts. */
export function resetAskCountCache(): void {
  cache.clear()
  noted.clear()
  ownerCache.clear()
}
