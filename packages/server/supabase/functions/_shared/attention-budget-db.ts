/**
 * FILE: packages/server/supabase/functions/_shared/attention-budget-db.ts
 * PURPOSE: Supervision debt and the attention budget (attention-budget.ts) against the database.
 *          api-repo only: it reads the held fixes' file lists through the quality gate's path rules,
 *          too heavy for api, api-ext and api-loop. The gate where fixes start (attention-gate.ts)
 *          asks api-repo (POST /v1/internal/attention-verdict, gateAnswer).
 *
 *          The week (ADR 0142, Proposed): what the gate let start in the last 7 days, read from
 *          attention_starts by attention_week() (migration 20261218200000). A fix let through is
 *          recorded by attention_reserve(), which decides and writes under one lock per owner, so a
 *          burst, or two callers at once, never takes more places than there are. Home and Promises
 *          show the same week the gate reads.
 *
 *          The debt (ownerDebt) is what already waits. It decides one thing: whether part of the week
 *          is kept for it. Cached a minute per owner per isolate. A debt that cannot be read keeps the
 *          share, and a week that cannot be read makes a likely fix wait.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'
import { isOpenFixPr } from './autofix-brakes.ts'
import { holdState } from './fold-holds.ts'
import { heldReadBucket, heldReadLeastMinutes, loadHeldShips, readHoldDecisions } from './hold-decisions-db.ts'
import { attentionVerdict, BACKLOG_PERCENT_DEFAULT, FIX_READ_FLOOR_MINUTES, HIGH_TIER_CALL, LIKELY_HISTORY, likelyNeedsPerson, newWorkMinutes, SECURITY_EXTRA_MAX, UNKNOWN_TIER_CALL, type AttentionVerdict, type LikelyCall, type WeekRoom } from './attention-budget.ts'
import { isCheckedSecurity, RANK, RANK_COLUMNS, rankName, rankOf, severityOrder, tierOf, type Rank, type RankName, type RankRow } from './attention-rank.ts'
import { fixRiskOf, personReads, storedPathRisk, type PathRisk } from './fix-risk.ts'
import { changeRisk } from './quality-gate.ts'
import { REPORT_TIER_COLUMNS, reportTier, worstTier, type ReportText, type ReportTier } from './report-risk.ts'
import { withoutUpkeep } from './upkeep-link-db.ts'

type Db = Pick<SupabaseClient, 'from' | 'rpc'>

const TTL_MS = 60_000
/** An app's record changes slowly: read it at most every 10 minutes. */
const RECORD_TTL_MS = 10 * 60_000
/** Open held pull requests older than this no longer count (a stale PR is closed, not read). */
const OPEN_HELD_MAX_AGE_MS = 60 * 86_400_000
/** "Waiting for your time" counts waits seen in this window. */
export const WAIT_WINDOW_MS = 24 * 3600_000
/**
 * A more urgent fix that waits holds a free place for this long after the gate last saw it. Each run asks
 * again, so one that can start takes its place on the next run; one that something else stops lets go.
 */
const AHEAD_WINDOW_MS = 2 * 3600_000

const flagCache = new Map<string, { at: number; on: boolean }>()
const ownerCache = new Map<string, { at: number; owner: string | null }>()
const budgetCache = new Map<string, { at: number; budget: OwnerBudget }>()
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
  /** Of heldShippedMinutes: shipped over 30 days ago and still never read. Nothing leaves the debt by age. */
  agedOutMinutes: number
  agedOutCount: number
  apps: number
}

/** The owner's weekly reading time and the share of it kept for what already waits. */
export interface OwnerBudget {
  minutes: number | null
  backlogPercent: number
}

const chunks = <T>(list: readonly T[], n = 100): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n))

/** A report's text changes rarely: its tier is kept for this isolate. */
const tierCache = new Map<string, { at: number; tier: ReportTier }>()

interface ReportCall {
  tier: ReportTier
  rank: Rank
  severity: number
  checkedSecurity: boolean
}
const UNKNOWN_CALL: ReportCall = { tier: 'unknown', rank: RANK.unknown, severity: severityOrder(null), checkedSecurity: false }

/**
 * How risky and how urgent each report's next fix is. A report that cannot be read is unknown (never
 * low, never urgent).
 */
async function reportCalls(db: Db, ids: readonly string[]): Promise<Map<string, ReportCall>> {
  const rows: RankRow[] = []
  const reads = await Promise.all(chunks([...new Set(ids)]).map((part) => db.from('reports').select(RANK_COLUMNS).in('id', part)))
  for (const { data, error } of reads) if (!error) rows.push(...((data ?? []) as unknown as RankRow[]))
  return new Map(rows.map((r) => [r.id, { tier: tierOf(r), rank: rankOf(r), severity: severityOrder(r.severity), checkedSecurity: isCheckedSecurity(r) }]))
}

/** Several reports in one fix: the strictest tier, the most urgent rank. */
function oneFix(calls: readonly ReportCall[]): ReportCall {
  if (calls.length === 0) return UNKNOWN_CALL
  return {
    tier: worstTier(calls.map((c) => c.tier)),
    rank: Math.min(...calls.map((c) => c.rank)) as Rank,
    severity: Math.min(...calls.map((c) => c.severity)),
    checkedSecurity: calls.some((c) => c.checkedSecurity),
  }
}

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

/** Is the gate on for this app (operators' feature attention_budget)? A flag that cannot be read is off. */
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

/** The person's weekly reading time; undefined when it could not be read. */
export async function readBudget(db: Db, userId: string, opts: { fresh?: boolean } = {}): Promise<OwnerBudget | undefined> {
  const hit = budgetCache.get(userId)
  if (hit && fresh(hit.at) && !opts.fresh) return hit.budget
  const { data, error } = await db.from('owner_attention_budgets').select('weekly_minutes, backlog_percent').eq('user_id', userId).maybeSingle()
  if (error) return undefined
  const row = data as { weekly_minutes?: number | null; backlog_percent?: number | null } | null
  const budget: OwnerBudget = {
    minutes: typeof row?.weekly_minutes === 'number' ? row.weekly_minutes : null,
    backlogPercent: typeof row?.backlog_percent === 'number' ? row.backlog_percent : BACKLOG_PERCENT_DEFAULT,
  }
  budgetCache.set(userId, { at: Date.now(), budget })
  return budget
}

/** Save the person's weekly reading time (null clears it), the share kept for waiting fixes, or both. */
export async function writeBudget(db: Db, userId: string, change: { minutes?: number | null; backlogPercent?: number }): Promise<boolean> {
  const row: Record<string, unknown> = { user_id: userId, set_at: new Date().toISOString() }
  if (change.minutes !== undefined) row.weekly_minutes = change.minutes
  if (change.backlogPercent !== undefined) row.backlog_percent = change.backlogPercent
  const { error } = await db.from('owner_attention_budgets').upsert(row, { onConflict: 'user_id' })
  budgetCache.delete(userId)
  return !error
}

/** The app ids a person owns (at most 200), without the public demo: nobody reads its fixes. Null when they could not be read. */
async function ownedApps(db: Db, ownerId: string): Promise<string[] | null> {
  const { data, error } = await db.from('projects').select('id, slug').eq('owner_id', ownerId).limit(200)
  if (error) return null
  return ((data ?? []) as Array<{ id: string; slug?: string | null }>).filter((p) => p.slug !== 'mushi-demo').map((p) => p.id)
}

interface WeekRow {
  project_id: string
  report_id: string
  report_ids: string[]
  kind: 'week' | 'security_extra'
  minutes: number
  in_week: boolean
  is_open: boolean
}

/** What the gate let start that still counts, newest rules in attention_week(); null when it could not be read. */
async function readWeek(db: Db, ownerId: string): Promise<WeekRow[] | null> {
  const { data, error } = await db.rpc('attention_week', { p_owner: ownerId })
  return error || !Array.isArray(data) ? null : (data as WeekRow[])
}

const weekUsed = (rows: readonly WeekRow[]) => rows.filter((r) => r.kind === 'week' && r.in_week).reduce((n, r) => n + r.minutes, 0)
const openExtras = (rows: readonly WeekRow[]) => rows.filter((r) => r.kind === 'security_extra' && r.is_open)

/** More urgent fixes waiting across the owner's apps, seen lately. Unreadable: none (the order is lost, never the limit). */
async function waitingAhead(db: Db, ownerId: string, rank: Rank, reportIds: readonly string[]): Promise<number> {
  if (rank === RANK.security) return 0
  const apps = await ownedApps(db, ownerId)
  if (!apps?.length) return 0
  const { data, error } = await db
    .from('attention_waits')
    .select('report_id')
    .in('project_id', apps)
    .lt('rank', rank)
    .gte('last_at', new Date(Date.now() - AHEAD_WINDOW_MS).toISOString())
    .limit(100)
  return error ? 0 : ((data ?? []) as Array<{ report_id: string }>).filter((w) => !reportIds.includes(w.report_id)).length
}

/**
 * Open fix PRs the AI review stopped that wait for a person (personReads: never a low-risk one, its
 * findings go back to the agent) and that nobody decided on their head, each at its reading-time lower
 * bound.
 */
async function openHeldMinutes(db: Db, projectIds: readonly string[]): Promise<{ minutes: number; count: number } | null> {
  if (projectIds.length === 0) return { minutes: 0, count: 0 }
  const since = new Date(Date.now() - OPEN_HELD_MAX_AGE_MS).toISOString()
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, project_id, agent, commit_sha, files_changed, expectation, lines_changed, pr_url, pr_state, merged_at, status')
    .in('project_id', projectIds as string[])
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .gte('created_at', since)
    .limit(1000)
  if (error) return null
  type A = { id: string; project_id: string; agent: string | null; commit_sha: string | null; files_changed: unknown; expectation: unknown; lines_changed: number | null; pr_url: string | null; pr_state: string | null; merged_at: string | null; status: string | null }
  const open = await withoutUpkeep(db, ((data ?? []) as A[]).filter((a) => isOpenFixPr(a)))
  if (open.length === 0) return { minutes: 0, count: 0 }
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
  const held = open.filter((a) => {
    const v = verdicts.get(a.id)
    return !!v && personReads(v.verdict, fixRiskOf({ path: pathRiskOf(a.files_changed, a.expectation), review: v.risk }))
  })
  if (held.length === 0) return { minutes: 0, count: 0 }
  const decisions = await readHoldDecisions(db as SupabaseClient, held.map((a) => a.id))
  let minutes = 0
  let count = 0
  for (const a of held) {
    if (holdState(decisions.get(a.id) ?? null, a.commit_sha) !== null) continue
    const files = Array.isArray(a.files_changed) ? a.files_changed.filter((f): f is string => typeof f === 'string') : []
    minutes += heldReadLeastMinutes(heldReadBucket(a.expectation, files, typeof a.lines_changed === 'number' ? a.lines_changed : null).bucket)
    count++
  }
  return { minutes, count }
}

/**
 * The owner's supervision debt across their apps, or null when any part could not be read (never a
 * made-up 0). Cached a minute per owner.
 */
export async function ownerDebt(db: Db, ownerId: string, opts: { fresh?: boolean } = {}): Promise<OwnerDebt | null> {
  const hit = debtCache.get(ownerId)
  if (hit && fresh(hit.at) && !opts.fresh) return hit.debt
  const apps = await ownedApps(db, ownerId)
  if (!apps) return null
  // In parallel: Promise health waits on this, and an owner can have many apps.
  const [held, open] = await Promise.all([
    Promise.all(apps.map((id) => loadHeldShips(db as SupabaseClient, id, { countsOnly: true }).catch(() => null))),
    openHeldMinutes(db, apps),
  ])
  if (!open || held.some((h) => h === null)) return null
  const sum = (pick: (c: NonNullable<(typeof held)[number]>['counts']) => number) => held.reduce((n, h) => n + (h ? pick(h.counts) : 0), 0)
  const heldShippedMinutes = sum((c) => c.highUnreadLeastMinutes)
  const debt: OwnerDebt = {
    minutes: heldShippedMinutes + open.minutes,
    heldShippedMinutes,
    openHeldMinutes: open.minutes,
    openHeld: open.count,
    agedOutMinutes: sum((c) => c.agedOutLeastMinutes),
    agedOutCount: sum((c) => c.agedOutHigh),
    apps: apps.length,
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

const UNREADABLE = 'Waiting for your time: Mushi Mushi could not read your weekly reading time or what it started this week, so it starts no fix that is likely to need you now. It tries again on the next run.'
const waits = (reason: string): AttentionVerdict => ({ allowed: false, brake: 'attention_budget', reason })

/** Everything the verdict for one app's next automatic fix rests on, but the fix itself. */
interface GateView {
  owner: string
  budget: number
  forNew: number
  room: WeekRoom | null
  /** Reports whose fix already counts this week: trying one again is the same reading. */
  counted: ReadonlySet<string>
}

/** The owner's week, or a verdict that needs none of it (no owner, no budget, unreadable). */
async function gateView(db: Db, projectId: string): Promise<GateView | AttentionVerdict> {
  const owner = await ownerOf(db, projectId)
  if (owner === undefined) return waits(UNREADABLE)
  if (owner === null) return { allowed: true, why: 'no_budget' }
  const budget = await readBudget(db, owner)
  if (budget === undefined) return waits(UNREADABLE)
  if (budget.minutes === null) return { allowed: true, why: 'no_budget' }
  const [debt, week] = await Promise.all([ownerDebt(db, owner), readWeek(db, owner)])
  // A debt that could not be read is never "nothing waits": the share stays kept.
  const forNew = newWorkMinutes(budget.minutes, budget.backlogPercent, debt === null || debt.minutes > 0)
  return { owner, budget: budget.minutes, forNew, room: week ? { budget: budget.minutes, forNew, used: weekUsed(week), securityExtraOpen: openExtras(week).length } : null, counted: new Set((week ?? []).filter((r) => r.in_week).flatMap((r) => r.report_ids)) }
}

/** High and unknown are always likely; a low tier asks the app's record (unreadable: never low). */
async function likelyCall(db: Db, projectId: string, tier: ReportTier): Promise<LikelyCall> {
  if (tier === 'high') return HIGH_TIER_CALL
  if (tier === 'unknown') return UNKNOWN_TIER_CALL
  return (await appRecord(db, projectId)) ?? { likely: true, basis: 'its record could not be read', needed: 0, of: 0 }
}

/** A wait, recorded for Home ("Waiting for your time") and for the order. Best effort: a failed write never blocks. */
async function recordWaits(db: Db, projectId: string, reportIds: readonly string[], rank: Rank): Promise<void> {
  const now = new Date().toISOString()
  const rows = reportIds.slice(0, 20).map((report_id) => ({ project_id: projectId, report_id, last_at: now, rank }))
  if (rows.length) await db.from('attention_waits').upsert(rows, { onConflict: 'project_id,report_id' }).then(() => undefined, () => undefined)
}

/**
 * The gate's answer (attention-gate.ts, via api-repo's internal route): null lets the fix start;
 * a string is why it waits, and the wait is recorded for Home. `reserve`: a fix let through is
 * recorded in the owner's week, decided again under the owner's lock. `claimed`: a lane already
 * started it, so it is recorded whatever is left.
 */
export async function gateAnswer(db: Db, input: { projectId: string; reportIds: readonly string[]; reserve: boolean; claimed?: boolean }): Promise<string | null> {
  const view = await gateView(db, input.projectId)
  if ('allowed' in view && view.allowed) return null
  const calls = await reportCalls(db, input.reportIds)
  const fix = oneFix(input.reportIds.map((id) => calls.get(id) ?? UNKNOWN_CALL))
  const likely = await likelyCall(db, input.projectId, fix.tier)
  // A low-risk fix in an app whose low-risk fixes rarely need a person waits for nothing, read or not.
  if (!likely.likely) return null
  const hold = async (reason: string) => {
    await recordWaits(db, input.projectId, input.reportIds, fix.rank)
    return reason
  }
  if ('allowed' in view) return hold(view.allowed ? UNREADABLE : view.reason)
  if (input.reportIds.some((id) => view.counted.has(id))) return null
  const ahead = view.room ? await waitingAhead(db, view.owner, fix.rank, input.reportIds) : 0
  const ask = (room: WeekRoom | null) => attentionVerdict({ budget: view.budget, room, likely, checkedSecurity: fix.checkedSecurity, ahead })
  const verdict = ask(view.room)
  if (!verdict.allowed && !input.claimed) return hold(verdict.reason)
  if (!input.reserve) return null
  const { data: got, error } = await db.rpc('attention_reserve', {
    p_owner: view.owner,
    p_project: input.projectId,
    p_report_ids: [...input.reportIds],
    p_tier: fix.tier,
    p_limit: view.forNew,
    p_security: fix.checkedSecurity,
    p_security_max: SECURITY_EXTRA_MAX,
    p_force: input.claimed === true,
  })
  if (input.claimed) return null
  if (error || typeof got !== 'string') return hold(UNREADABLE)
  // Another caller took the last place since the week was read.
  if (got === 'full') return hold((ask(view.room && { ...view.room, used: Math.max(view.room.used, view.forNew), securityExtraOpen: SECURITY_EXTRA_MAX }) as { reason: string }).reason)
  return null
}

/**
 * The gate's answer for several separate fixes (spend-down's candidates, a lane's own picks): why each
 * waits; a report left out may start. The most urgent take the free places, so the rest wait. Nothing
 * is reserved. Only the most urgent waiting one is recorded for Home, which counts fixes, not polls.
 */
export async function gateAnswers(db: Db, input: { projectId: string; reportIds: readonly string[] }): Promise<Record<string, string>> {
  const view = await gateView(db, input.projectId)
  if ('allowed' in view && view.allowed) return {}
  const calls = await reportCalls(db, input.reportIds)
  const order = input.reportIds.map((id) => ({ id, ...(calls.get(id) ?? UNKNOWN_CALL) })).sort((a, b) => a.rank - b.rank || a.severity - b.severity)
  const aheadOf = new Map<Rank, number>()
  const likelyOf = new Map<ReportTier, LikelyCall>()
  const out: Record<string, string> = {}
  let first: { id: string; rank: Rank } | null = null
  let taken = 0
  let extras = 0
  for (const fix of order) {
    if (!likelyOf.has(fix.tier)) likelyOf.set(fix.tier, await likelyCall(db, input.projectId, fix.tier))
    const likely = likelyOf.get(fix.tier)!
    if (!likely.likely || (!('allowed' in view) && view.counted.has(fix.id))) continue
    let verdict: AttentionVerdict
    if ('allowed' in view) verdict = view
    else {
      if (view.room && !aheadOf.has(fix.rank)) aheadOf.set(fix.rank, await waitingAhead(db, view.owner, fix.rank, input.reportIds))
      const room = view.room && { ...view.room, used: view.room.used + taken * FIX_READ_FLOOR_MINUTES, securityExtraOpen: view.room.securityExtraOpen + extras }
      verdict = attentionVerdict({ budget: view.budget, room, likely, checkedSecurity: fix.checkedSecurity, ahead: aheadOf.get(fix.rank) ?? 0 })
    }
    if (verdict.allowed) {
      if (verdict.why === 'within') taken++
      if (verdict.why === 'security_extra') extras++
      continue
    }
    out[fix.id] = verdict.reason
    first ??= { id: fix.id, rank: fix.rank }
  }
  if (first) await recordWaits(db, input.projectId, [first.id], first.rank)
  return out
}

/** What the console shows: the person's budget, their debt and the fixes waiting, for one app's page. */
export interface AttentionSummary {
  /** The release flag is on for this app (the gate acts); off, the debt is shown and nothing waits. */
  gateOn: boolean
  budgetMinutes: number | null
  /** What already waits: a pile, shown and never compared with the week. */
  debt: OwnerDebt | null
  /** The last 7 days as the gate reads them. Null: no budget is set, or it could not be read. */
  week: { budgetMinutes: number; backlogShare: number; forNewMinutes: number; usedMinutes: number; leftMinutes: number; started: number } | null
  /**
   * The automatic week started when this shipped (attention_counting_since, stamped when migration
   * 20261218210000 was applied). The page says "counting since" until seven days have passed. Null: not read.
   */
  countingSince: string | null
  /**
   * Fixes the owner started themselves with "Fix it" in the last 7 days: they never wait and use none of
   * the week, but they still take time to read. `leastMinutes` counts the ones likely to need the owner
   * at the 10-minute floor. An agent account's starts are automatic, never here. Null: not read.
   */
  startedByYou: { count: number; leastMinutes: number } | null
  /** Checked high or critical security fixes open now that started although the week was full. Null: not read. */
  securityExtra: { open: number; max: number; items: Array<{ projectId: string; projectName: string | null; reportId: string }> } | null
  /** Automatic fixes that waited for the owner's time in the last day, on this app. Null: not read. */
  waiting: number | null
  /** The same, by how urgent, in the order they start. */
  waitingBy: Record<RankName, number> | null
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
  if (owner === null) return { gateOn: false, budgetMinutes: null, debt: null, week: null, countingSince: null, startedByYou: null, securityExtra: null, waiting: 0, waitingBy: null, record: null, canSet: false }
  const [gateOn, budget, debt, weekRows, record, waited, since, mine] = await Promise.all([
    attentionOn(db, projectId),
    readBudget(db, owner, { fresh: true }),
    // Cached a minute per owner: Home and Promises read this on every load (one held-fixes read per app).
    ownerDebt(db, owner),
    readWeek(db, owner),
    appRecord(db, projectId),
    db.from('attention_waits').select('rank').eq('project_id', projectId).gte('last_at', new Date(Date.now() - WAIT_WINDOW_MS).toISOString()).limit(1000),
    countingSince(db),
    startedBy(db, owner),
  ])
  const minutes = budget?.minutes ?? null
  let week: AttentionSummary['week'] = null
  if (budget && minutes !== null && weekRows) {
    const forNewMinutes = newWorkMinutes(minutes, budget.backlogPercent, debt === null || debt.minutes > 0)
    const usedMinutes = weekUsed(weekRows)
    week = { budgetMinutes: minutes, backlogShare: budget.backlogPercent / 100, forNewMinutes, usedMinutes, leftMinutes: Math.max(0, forNewMinutes - usedMinutes), started: weekRows.filter((r) => r.kind === 'week' && r.in_week).length }
  }
  const ranks = waited.error ? null : ((waited.data ?? []) as Array<{ rank: number | null }>).map((w) => rankName(w.rank))
  const waitingBy = ranks && { security: 0, cameBack: 0, high: 0, unknown: 0, low: 0 }
  for (const r of ranks ?? []) waitingBy![r]++
  return {
    gateOn,
    budgetMinutes: minutes,
    debt,
    week,
    countingSince: since,
    startedByYou: mine,
    securityExtra: weekRows && (await extraItems(db, openExtras(weekRows))),
    waiting: ranks ? ranks.length : null,
    waitingBy,
    record,
    canSet: owner === userId,
  }
}

/** When the week began counting; null when it could not be read (or the stamp is not there yet). */
async function countingSince(db: Db): Promise<string | null> {
  const { data, error } = await db.rpc('attention_counting_since', {})
  return error || typeof data !== 'string' ? null : data
}

/** The owner's own "Fix it" starts in the last 7 days, one per report; null when they could not be read. */
async function startedBy(db: Db, owner: string): Promise<{ count: number; leastMinutes: number } | null> {
  const apps = await ownedApps(db, owner)
  if (!apps) return null
  if (apps.length === 0) return { count: 0, leastMinutes: 0 }
  const { data, error } = await db
    .from('fix_dispatch_jobs')
    .select('report_id, project_id, status')
    .in('project_id', apps)
    .eq('requested_by', owner)
    .eq('dispatch_metadata->>trigger', 'manual')
    .neq('status', 'skipped')
    .gte('created_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
    .limit(500)
  if (error) return null
  const reports = new Map<string, string>()
  for (const j of (data ?? []) as Array<{ report_id: string | null; project_id: string }>) if (j.report_id) reports.set(j.report_id, j.project_id)
  const calls = await reportCalls(db, [...reports.keys()])
  let leastMinutes = 0
  for (const [id, projectId] of reports) {
    const tier = calls.get(id)?.tier ?? 'unknown'
    if ((await likelyCall(db, projectId, tier)).likely) leastMinutes += FIX_READ_FLOOR_MINUTES
  }
  return { count: reports.size, leastMinutes }
}

async function extraItems(db: Db, rows: readonly WeekRow[]): Promise<NonNullable<AttentionSummary['securityExtra']>> {
  const names = new Map<string, string | null>()
  if (rows.length) {
    const { data } = await db.from('projects').select('id, name').in('id', [...new Set(rows.map((r) => r.project_id))])
    for (const p of (data ?? []) as Array<{ id: string; name: string | null }>) names.set(p.id, p.name)
  }
  return { open: rows.length, max: SECURITY_EXTRA_MAX, items: rows.map((r) => ({ projectId: r.project_id, projectName: names.get(r.project_id) ?? null, reportId: r.report_id })) }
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
