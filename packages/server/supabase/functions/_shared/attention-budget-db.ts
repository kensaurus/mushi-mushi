/**
 * FILE: packages/server/supabase/functions/_shared/attention-budget-db.ts
 * PURPOSE: Supervision debt and the attention budget (attention-budget.ts) against the database.
 *          api-repo only: it reads the held fixes' file lists through the quality gate's path rules,
 *          too heavy for api, api-ext and api-loop. The gate where fixes start (attention-gate.ts)
 *          asks api-repo (POST /v1/internal/attention-verdict, gateAnswer).
 *
 *          One place reads the debt (ownerDebt) and one rule decides (attentionVerdict): the gate
 *          that holds an automatic fix and the number Home and Promises show are the same number.
 *
 *          Like the ask cap (ask-cap-db.ts), the debt is cached a minute per owner per isolate; a fix
 *          the budget lets through reserves its reading time in the cached debt, so a burst inside
 *          the minute never overshoots. Reads fail closed for a fix likely to need a person: an
 *          unreadable debt is never "0 to read".
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'
import { isOpenFixPr } from './autofix-brakes.ts'
import { holdState } from './fold-holds.ts'
import { heldReadBucket, heldReadLeastMinutes, loadHeldShips, readHoldDecisions } from './hold-decisions-db.ts'
import { attentionVerdict, HIGH_TIER_CALL, LIKELY_HISTORY, likelyNeedsPerson, UNKNOWN_TIER_CALL, type AttentionVerdict, type LikelyCall } from './attention-budget.ts'
import { fixRiskOf, personReads, storedPathRisk, type PathRisk } from './fix-risk.ts'
import { changeRisk } from './quality-gate.ts'
import { REPORT_TIER_COLUMNS, reportTier, worstTier, type ReportText, type ReportTier } from './report-risk.ts'

type Db = Pick<SupabaseClient, 'from'>

const TTL_MS = 60_000
/** An app's record changes slowly: read it at most every 10 minutes. */
const RECORD_TTL_MS = 10 * 60_000
/** Open held pull requests older than this no longer count (a stale PR is closed, not read). */
const OPEN_HELD_MAX_AGE_MS = 60 * 86_400_000
/** A queued or running job older than this no longer counts as in flight (a stuck job never holds the gate). */
const IN_FLIGHT_MAX_AGE_MS = 6 * 3600_000
/** "Waiting for your time" counts waits seen in this window. */
export const WAIT_WINDOW_MS = 24 * 3600_000

const flagCache = new Map<string, { at: number; on: boolean }>()
const ownerCache = new Map<string, { at: number; owner: string | null }>()
const budgetCache = new Map<string, { at: number; minutes: number | null }>()
const debtCache = new Map<string, { at: number; debt: OwnerDebt }>()
const recordCache = new Map<string, { at: number; call: LikelyCall }>()

const fresh = (at: number, ttl = TTL_MS) => Date.now() - at < ttl

/** What waits on the owner to read, across their apps, at each item's reading-time lower bound. */
export interface OwnerDebt {
  minutes: number
  /** Held high-risk fixes that shipped and nobody read since (Sign-offs' sum). */
  heldShippedMinutes: number
  /** Open fix pull requests the AI review stopped that wait for a person, with no decision on their head. */
  openHeldMinutes: number
  openHeld: number
  apps: number
  /**
   * Fixes already started and not reviewed yet, per app (queued or running automatic jobs, active lane
   * claims, open fix PRs with no completed review), of high or unknown risk: each needs a person, so the
   * gate counts them at the 10-minute floor. Not part of `minutes`, which is what waits to be read now.
   */
  inFlightByApp: Record<string, number>
  /** The same for low-risk fixes: counted only in an app whose low-risk fixes are likely to need a person. */
  inFlightLowByApp: Record<string, number>
}

/** Started fixes per app, by whether their risk tier always needs a person. */
interface Flight {
  person: Map<string, number>
  low: Map<string, number>
}
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
const chunks = <T>(list: readonly T[], n = 100): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n))

/** A report's text changes rarely: its tier is kept for this isolate. */
const tierCache = new Map<string, { at: number; tier: ReportTier }>()

/** The risk tier of each report's next fix. A report that cannot be read is unknown (never low). */
async function reportTiers(db: Db, ids: readonly string[]): Promise<Map<string, ReportTier>> {
  const out = new Map<string, ReportTier>()
  const missing: string[] = []
  for (const id of new Set(ids)) {
    const hit = tierCache.get(id)
    if (hit && fresh(hit.at, RECORD_TTL_MS)) out.set(id, hit.tier)
    else missing.push(id)
  }
  const reads = await Promise.all(chunks(missing).map((part) => db.from('reports').select(REPORT_TIER_COLUMNS).in('id', part)))
  for (const { data, error } of reads) {
    if (error) continue
    for (const row of (data ?? []) as unknown as Array<ReportText & { id: string }>) {
      const tier = reportTier(row)
      tierCache.set(row.id, { at: Date.now(), tier })
      out.set(row.id, tier)
    }
  }
  for (const id of missing) if (!out.has(id)) out.set(id, 'unknown')
  return out
}

/** The path risk of a fix: its recorded files', else its stored contract's, else null. */
function pathRiskOf(files: unknown, expectation: unknown): PathRisk | null {
  const list = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : []
  return list.length ? changeRisk(list.map((filename) => ({ filename, patch: null })), true).tier : storedPathRisk(expectation)
}

/** Is the gate on for this app (release flag attention_budget)? A flag that cannot be read is off. */
export async function attentionOn(db: Db, projectId: string): Promise<boolean> {
  const hit = flagCache.get(projectId)
  if (hit && fresh(hit.at)) return hit.on
  const on = await releaseFlagOn(db as SupabaseClient, projectId, 'attention_budget').catch(() => false)
  flagCache.set(projectId, { at: Date.now(), on })
  return on
}

/** The app's owner; null when it has none, undefined when it could not be read. */
async function ownerOf(db: Db, projectId: string): Promise<string | null | undefined> {
  const hit = ownerCache.get(projectId)
  if (hit && fresh(hit.at)) return hit.owner
  const { data, error } = await db.from('projects').select('owner_id').eq('id', projectId).maybeSingle()
  if (error) return undefined
  const owner = (data as { owner_id?: string | null } | null)?.owner_id ?? null
  ownerCache.set(projectId, { at: Date.now(), owner })
  return owner
}

/** The person's weekly reading minutes; null when not set, undefined when it could not be read. */
export async function readBudget(db: Db, userId: string, opts: { fresh?: boolean } = {}): Promise<number | null | undefined> {
  const hit = budgetCache.get(userId)
  if (hit && fresh(hit.at) && !opts.fresh) return hit.minutes
  const { data, error } = await db.from('owner_attention_budgets').select('weekly_minutes').eq('user_id', userId).maybeSingle()
  // Before the migration the table is missing: no budget is set anywhere yet.
  if (error) return (error as { code?: string }).code === '42P01' ? null : undefined
  const v = (data as { weekly_minutes?: number | null } | null)?.weekly_minutes
  const minutes = typeof v === 'number' ? v : null
  budgetCache.set(userId, { at: Date.now(), minutes })
  return minutes
}

/** Save (or clear) the person's weekly reading minutes. */
export async function writeBudget(db: Db, userId: string, minutes: number | null): Promise<boolean> {
  const { error } = await db.from('owner_attention_budgets').upsert({ user_id: userId, weekly_minutes: minutes, set_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (!error) budgetCache.set(userId, { at: Date.now(), minutes })
  return !error
}

/** The app ids a person owns (at most 200). Null when they could not be read. */
async function ownedApps(db: Db, ownerId: string): Promise<string[] | null> {
  const { data, error } = await db.from('projects').select('id').eq('owner_id', ownerId).limit(200)
  if (error) return null
  return ((data ?? []) as Array<{ id: string }>).map((p) => p.id)
}

/** In-flight automatic starts per app with no PR yet: queued or running cloud jobs, active lane claims. */
async function inFlightStarts(db: Db, projectIds: readonly string[]): Promise<Flight | null> {
  const out: Flight = { person: new Map(), low: new Map() }
  if (projectIds.length === 0) return out
  const since = new Date(Date.now() - IN_FLIGHT_MAX_AGE_MS).toISOString()
  const [jobs, claims] = await Promise.all([
    db.from('fix_dispatch_jobs').select('project_id, report_id').in('project_id', projectIds as string[]).in('status', ['queued', 'running']).eq('dispatch_metadata->>trigger', 'automatic').gte('created_at', since).limit(500),
    db.from('work_claims').select('project_id, report_id').in('project_id', projectIds as string[]).eq('status', 'active').eq('from_queue', false).is('pr_url', null).gt('lease_until', new Date().toISOString()).limit(500),
  ])
  if (jobs.error || claims.error) return null
  const rows = [...(jobs.data ?? []), ...(claims.data ?? [])] as Array<{ project_id: string; report_id: string | null }>
  const tiers = await reportTiers(db, rows.map((r) => r.report_id).filter((x): x is string => !!x))
  for (const r of rows) bump(tiers.get(r.report_id ?? '') === 'low' ? out.low : out.person, r.project_id)
  return out
}

/**
 * Open fix PRs the AI review stopped that wait for a person (personReads: never a low-risk one, its
 * findings go back to the agent) and that nobody decided on their head, each at its reading-time lower
 * bound; and, per app, the open fix PRs no review has finished yet (in flight).
 */
async function openHeldMinutes(db: Db, projectIds: readonly string[]): Promise<{ minutes: number; count: number; unreviewed: Flight } | null> {
  const unreviewed: Flight = { person: new Map(), low: new Map() }
  if (projectIds.length === 0) return { minutes: 0, count: 0, unreviewed }
  const since = new Date(Date.now() - OPEN_HELD_MAX_AGE_MS).toISOString()
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, project_id, commit_sha, files_changed, expectation, lines_changed, pr_url, pr_state, merged_at, status')
    .in('project_id', projectIds as string[])
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .gte('created_at', since)
    .limit(1000)
  if (error) return null
  type A = { id: string; project_id: string; commit_sha: string | null; files_changed: unknown; expectation: unknown; lines_changed: number | null; pr_url: string | null; pr_state: string | null; merged_at: string | null; status: string | null }
  const open = ((data ?? []) as A[]).filter((a) => isOpenFixPr(a))
  if (open.length === 0) return { minutes: 0, count: 0, unreviewed }
  const verdicts = new Map<string, { verdict: string; risk: string | null }>()
  const ids = open.map((a) => a.id)
  for (let i = 0; i < ids.length; i += 100) {
    const { data: r, error: rErr } = await db
      .from('fix_reviews')
      .select('fix_attempt_id, verdict, risk, completed_at')
      .in('fix_attempt_id', ids.slice(i, i + 100))
      .eq('status', 'completed')
      .not('verdict', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1000)
    if (rErr) return null
    for (const x of (r ?? []) as Array<{ fix_attempt_id: string; verdict: string; risk: string | null }>) if (!verdicts.has(x.fix_attempt_id)) verdicts.set(x.fix_attempt_id, { verdict: x.verdict, risk: x.risk ?? null })
  }
  for (const a of open) {
    if (verdicts.has(a.id)) continue
    const path = pathRiskOf(a.files_changed, a.expectation)
    bump(path === null || path === 'high' ? unreviewed.person : unreviewed.low, a.project_id)
  }
  const held = open.filter((a) => {
    const v = verdicts.get(a.id)
    return !!v && personReads(v.verdict, fixRiskOf({ path: pathRiskOf(a.files_changed, a.expectation), review: v.risk }))
  })
  if (held.length === 0) return { minutes: 0, count: 0, unreviewed }
  const decisions = await readHoldDecisions(db as SupabaseClient, held.map((a) => a.id))
  let minutes = 0
  let count = 0
  for (const a of held) {
    if (holdState(decisions.get(a.id) ?? null, a.commit_sha) !== null) continue
    const files = Array.isArray(a.files_changed) ? a.files_changed.filter((f): f is string => typeof f === 'string') : []
    minutes += heldReadLeastMinutes(heldReadBucket(a.expectation, files, typeof a.lines_changed === 'number' ? a.lines_changed : null).bucket)
    count++
  }
  return { minutes, count, unreviewed }
}

/**
 * The owner's supervision debt across their apps, or null when any part could not be read (never a
 * made-up 0). Cached a minute per owner; `reserve` adds a fix just let through.
 */
export async function ownerDebt(db: Db, ownerId: string, opts: { fresh?: boolean } = {}): Promise<OwnerDebt | null> {
  const hit = debtCache.get(ownerId)
  if (hit && fresh(hit.at) && !opts.fresh) return hit.debt
  const apps = await ownedApps(db, ownerId)
  if (!apps) return null
  // In parallel: Promise health waits on this, and an owner can have many apps.
  const [held, open, starts] = await Promise.all([
    Promise.all(apps.map((id) => loadHeldShips(db as SupabaseClient, id, { countsOnly: true }).catch(() => null))),
    openHeldMinutes(db, apps),
    inFlightStarts(db, apps),
  ])
  if (!open || !starts || held.some((h) => h === null)) return null
  const heldShippedMinutes = held.reduce((n, h) => n + (h?.counts.highUnreadLeastMinutes ?? 0), 0)
  const sum = (a: Map<string, number>, b: Map<string, number>) => {
    const out: Record<string, number> = {}
    for (const [id, n] of [...a, ...b]) out[id] = (out[id] ?? 0) + n
    return out
  }
  const debt: OwnerDebt = {
    minutes: heldShippedMinutes + open.minutes,
    heldShippedMinutes,
    openHeldMinutes: open.minutes,
    openHeld: open.count,
    apps: apps.length,
    inFlightByApp: sum(starts.person, open.unreviewed.person),
    inFlightLowByApp: sum(starts.low, open.unreviewed.low),
  }
  debtCache.set(ownerId, { at: Date.now(), debt })
  return debt
}

/**
 * The app's record for low-risk reports: of its last reviewed fixes of such reports, how many needed a
 * person (fix-risk.ts: high or unknown risk, or a hold that was not low risk). A missing file list
 * takes the stored contract's risk and the review's own. Null when it could not be read. Cached 10
 * minutes per app.
 */
export async function appRecord(db: Db, projectId: string): Promise<LikelyCall | null> {
  const hit = recordCache.get(projectId)
  if (hit && fresh(hit.at, RECORD_TTL_MS)) return hit.call
  const { data, error } = await db
    .from('fix_reviews')
    .select('fix_attempt_id, report_id, verdict, risk, completed_at')
    .eq('project_id', projectId)
    .eq('status', 'completed')
    .not('verdict', 'is', null)
    .order('completed_at', { ascending: false })
    .limit(LIKELY_HISTORY * 5)
  if (error) return null
  type R = { fix_attempt_id: string; report_id: string | null; verdict: string; risk: string | null }
  const latest = new Map<string, R>()
  for (const r of (data ?? []) as R[]) if (!latest.has(r.fix_attempt_id)) latest.set(r.fix_attempt_id, r)
  const tiers = await reportTiers(db, [...latest.values()].map((r) => r.report_id).filter((x): x is string => !!x))
  const low = [...latest.values()].filter((r) => tiers.get(r.report_id ?? '') === 'low').slice(0, LIKELY_HISTORY)
  const paths = new Map<string, PathRisk | null>()
  if (low.length) {
    const { data: a, error: aErr } = await db.from('fix_attempts').select('id, files_changed, expectation').in('id', low.map((r) => r.fix_attempt_id))
    if (aErr) return null
    for (const x of (a ?? []) as Array<{ id: string; files_changed: unknown; expectation: unknown }>) paths.set(x.id, pathRiskOf(x.files_changed, x.expectation))
  }
  const call = likelyNeedsPerson(
    low.map((r) => {
      const risk = fixRiskOf({ path: paths.get(r.fix_attempt_id) ?? null, review: r.risk })
      return { neededPerson: risk === 'high' || risk === 'unknown' || personReads(r.verdict, risk) }
    }),
  )
  recordCache.set(projectId, { at: Date.now(), call })
  return call
}

const UNREADABLE = 'Waiting for your time: Mushi Mushi could not read your weekly reading time or what waits for you, so it starts no fix that is likely to need you now. It tries again on the next run.'

/** The verdict for one app's next automatic fix of this risk tier, without recording anything. */
async function verdictFor(db: Db, projectId: string, tier: ReportTier): Promise<{ verdict: AttentionVerdict; owner: string | null }> {
  const owner = await ownerOf(db, projectId)
  if (owner === undefined) return { verdict: { allowed: false, brake: 'attention_budget', reason: UNREADABLE }, owner: null }
  if (owner === null) return { verdict: { allowed: true, why: 'no_budget' }, owner }
  const budget = await readBudget(db, owner)
  if (budget === undefined) return { verdict: { allowed: false, brake: 'attention_budget', reason: UNREADABLE }, owner }
  if (budget === null) return { verdict: { allowed: true, why: 'no_budget' }, owner }
  // High and unknown are always likely; a low tier asks the app's record (unreadable: never low).
  const likely = tier === 'high' ? HIGH_TIER_CALL : tier === 'unknown' ? UNKNOWN_TIER_CALL : (await appRecord(db, projectId)) ?? { likely: true, basis: 'its record could not be read', needed: 0, of: 0 }
  if (!likely.likely) return { verdict: { allowed: true, why: 'unlikely' }, owner }
  const debt = await ownerDebt(db, owner)
  // Fixes already started in the owner's apps that are likely to need a person: every high or unknown
  // one, and a low-risk one where the app's record says so.
  let inFlight = Object.values(debt?.inFlightByApp ?? {}).reduce((n, x) => n + x, 0)
  for (const [app, n] of Object.entries(debt?.inFlightLowByApp ?? {})) {
    if (n > 0 && ((await appRecord(db, app))?.likely ?? true)) inFlight += n
  }
  return { verdict: attentionVerdict({ budget, debt: debt?.minutes ?? null, likely, inFlight }), owner }
}

/** A let-through fix is in flight from now: the cached debt counts it until the next read sees it. */
function reserve(owner: string | null, projectId: string): void {
  if (!owner) return
  const hit = debtCache.get(owner)
  if (hit) debtCache.set(owner, { at: hit.at, debt: { ...hit.debt, inFlightByApp: { ...hit.debt.inFlightByApp, [projectId]: (hit.debt.inFlightByApp[projectId] ?? 0) + 1 } } })
}

/** A wait, recorded for Home ("Waiting for your time"). Best effort: a failed write never blocks. */
async function recordWaits(db: Db, projectId: string, reportIds: readonly string[]): Promise<void> {
  const now = new Date().toISOString()
  const rows = reportIds.slice(0, 20).map((report_id) => ({ project_id: projectId, report_id, last_at: now }))
  if (rows.length) await db.from('attention_waits').upsert(rows, { onConflict: 'project_id,report_id' }).then(() => undefined, () => undefined)
}

/**
 * The gate's answer (attention-gate.ts, via api-repo's internal route): null lets the fix start;
 * a string is why it waits, and the waits are recorded for Home. `reserve`: a fix let through
 * reserves its reading time in the cached debt, so a burst inside the minute never overshoots.
 */
export async function gateAnswer(db: Db, input: { projectId: string; reportIds: readonly string[]; reserve: boolean }): Promise<string | null> {
  const tiers = await reportTiers(db, input.reportIds)
  const { verdict, owner } = await verdictFor(db, input.projectId, worstTier(input.reportIds.map((id) => tiers.get(id) ?? 'unknown')))
  if (!verdict.allowed) {
    await recordWaits(db, input.projectId, input.reportIds)
    return verdict.reason
  }
  if (input.reserve && verdict.why === 'within') reserve(owner, input.projectId)
  return null
}

/**
 * The gate's answer for several separate fixes (spend-down's candidates, a lane's own picks): why each
 * waits; a report left out may start. Nothing is reserved. Only the first waiting one is recorded for
 * Home, which counts fixes, not polls.
 */
export async function gateAnswers(db: Db, input: { projectId: string; reportIds: readonly string[] }): Promise<Record<string, string>> {
  const tiers = await reportTiers(db, input.reportIds)
  const byTier = new Map<ReportTier, string | null>()
  const out: Record<string, string> = {}
  for (const id of input.reportIds) {
    const tier = tiers.get(id) ?? 'unknown'
    if (!byTier.has(tier)) {
      const { verdict } = await verdictFor(db, input.projectId, tier)
      byTier.set(tier, verdict.allowed ? null : verdict.reason)
    }
    const why = byTier.get(tier)
    if (why) out[id] = why
  }
  const first = input.reportIds.find((id) => out[id])
  if (first) await recordWaits(db, input.projectId, [first])
  return out
}

/** What the console shows: the person's budget, their debt and the fixes waiting, for one app's page. */
export interface AttentionSummary {
  /** The release flag is on for this app (the gate acts); off, the debt is shown and nothing waits. */
  gateOn: boolean
  budgetMinutes: number | null
  debt: OwnerDebt | null
  /** Automatic fixes that waited for the owner's time in the last day, on this app. Null: not read. */
  waiting: number | null
  /** The app's record for low-risk fixes, said in words ("12 of the last 30 reviewed low-risk fixes needed a person"). */
  record: LikelyCall | null
  /** The person looking is the app's owner: the budget is theirs to set. */
  canSet: boolean
}

/**
 * The summary for one app's page: its owner's budget and debt (the person who supervises its fixes),
 * whoever is looking. The budget is read fresh; the debt shares the gate's one-minute cache. Null when
 * the owner could not be read.
 */
export async function attentionSummary(db: Db, userId: string, projectId: string): Promise<AttentionSummary | null> {
  const owner = await ownerOf(db, projectId)
  if (owner === undefined) return null
  if (owner === null) return { gateOn: false, budgetMinutes: null, debt: null, waiting: 0, record: null, canSet: false }
  const [gateOn, budget, debt, record, waits] = await Promise.all([
    attentionOn(db, projectId),
    readBudget(db, owner, { fresh: true }),
    // Cached a minute per owner: Home and Promises read this on every load (one held-fixes read per app).
    ownerDebt(db, owner),
    appRecord(db, projectId),
    db.from('attention_waits').select('report_id', { count: 'exact', head: true }).eq('project_id', projectId).gte('last_at', new Date(Date.now() - WAIT_WINDOW_MS).toISOString()),
  ])
  const w = waits as { count?: number | null; error?: { code?: string } | null }
  return {
    gateOn,
    budgetMinutes: budget ?? null,
    debt,
    waiting: w.error ? ((w.error.code === '42P01') ? 0 : null) : (w.count ?? 0),
    record,
    canSet: owner === userId,
  }
}

/** @internal Tests only: forget cached reads. */
export function resetAttentionCache(): void {
  flagCache.clear()
  ownerCache.clear()
  budgetCache.clear()
  debtCache.clear()
  recordCache.clear()
  tierCache.clear()
}
