/**
 * FILE: packages/server/supabase/functions/_shared/attention-budget-db.ts
 * PURPOSE: Supervision debt and the attention budget (attention-budget.ts) against the database,
 *          behind the release flag `attention_budget` (ring 0).
 *
 *          One place reads the debt (ownerDebt) and one rule decides (attentionVerdict): the gate
 *          that holds an automatic fix and the number Home and Promises show are the same number.
 *
 *          Like the ask cap (ask-cap-db.ts), reads are cached a minute per owner per isolate and
 *          only when an automatic fix would start; a fix the budget lets through reserves its
 *          reading time in the cached debt, so a burst inside the minute never overshoots. Reads
 *          fail closed for a fix likely to need a person: an unreadable debt is never "0 to read".
 *
 *   attention_waits   one row per report an automatic fix waited on (upserted on each wait,
 *                     deleted when its fix starts): what Home shows as "Waiting for your time".
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'
import { isOpenFixPr } from './autofix-brakes.ts'
import { holdState, isHeldVerdict } from './fold-holds.ts'
import { heldReadBucket, heldReadLeastMinutes, heldRiskOf, loadHeldShips, readHoldDecisions } from './hold-decisions-db.ts'
import { attentionVerdict, FIX_READ_FLOOR_MINUTES, LIKELY_HISTORY, likelyNeedsPerson, type AttentionVerdict, type FixRecordRow, type LikelyCall } from './attention-budget.ts'

type Db = Pick<SupabaseClient, 'from'>

/** The release flag that turns the budget's gate on for an app. */
export const ATTENTION_FLAG = 'attention_budget'
const TTL_MS = 60_000
/** An app's record changes slowly: read it at most every 10 minutes. */
const RECORD_TTL_MS = 10 * 60_000
/** Open held pull requests older than this no longer count (a stale PR is closed, not read). */
const OPEN_HELD_MAX_AGE_MS = 60 * 86_400_000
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
  /** Open fix pull requests the AI review held, with no person's decision on their head. */
  openHeldMinutes: number
  openHeld: number
  apps: number
}

/** Is the budget's gate on for this app (release flag)? A flag that cannot be read is off. */
export async function attentionOn(db: Db, projectId: string): Promise<boolean> {
  const hit = flagCache.get(projectId)
  if (hit && fresh(hit.at)) return hit.on
  const on = await releaseFlagOn(db as SupabaseClient, projectId, ATTENTION_FLAG).catch(() => false)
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

/** Open fix PRs the AI review held and no person decided on their head, each at its reading-time lower bound. */
async function openHeldMinutes(db: Db, projectIds: readonly string[]): Promise<{ minutes: number; count: number } | null> {
  if (projectIds.length === 0) return { minutes: 0, count: 0 }
  const since = new Date(Date.now() - OPEN_HELD_MAX_AGE_MS).toISOString()
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, commit_sha, files_changed, expectation, lines_changed, pr_url, pr_state, merged_at, status')
    .in('project_id', projectIds as string[])
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .gte('created_at', since)
    .limit(1000)
  if (error) return null
  type A = { id: string; commit_sha: string | null; files_changed: unknown; expectation: unknown; lines_changed: number | null; pr_url: string | null; pr_state: string | null; merged_at: string | null; status: string | null }
  const open = ((data ?? []) as A[]).filter((a) => isOpenFixPr(a))
  if (open.length === 0) return { minutes: 0, count: 0 }
  const verdicts = new Map<string, string>()
  const ids = open.map((a) => a.id)
  for (let i = 0; i < ids.length; i += 100) {
    const { data: r, error: rErr } = await db
      .from('fix_reviews')
      .select('fix_attempt_id, verdict, completed_at')
      .in('fix_attempt_id', ids.slice(i, i + 100))
      .eq('status', 'completed')
      .not('verdict', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1000)
    if (rErr) return null
    for (const x of (r ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) if (!verdicts.has(x.fix_attempt_id)) verdicts.set(x.fix_attempt_id, x.verdict)
  }
  const held = open.filter((a) => isHeldVerdict(verdicts.get(a.id)))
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
 * made-up 0). Cached a minute per owner; `reserve` adds a fix just let through.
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
  const heldShippedMinutes = held.reduce((n, h) => n + (h?.counts.highUnreadLeastMinutes ?? 0), 0)
  const debt: OwnerDebt = { minutes: heldShippedMinutes + open.minutes, heldShippedMinutes, openHeldMinutes: open.minutes, openHeld: open.count, apps: apps.length }
  debtCache.set(ownerId, { at: Date.now(), debt })
  return debt
}

/**
 * The app's record: of its last reviewed fixes, how many the AI review held or were high risk in tier
 * 1–2 (or of unknown risk). Null when it could not be read. Cached 10 minutes per app.
 */
export async function appRecord(db: Db, projectId: string): Promise<LikelyCall | null> {
  const hit = recordCache.get(projectId)
  if (hit && fresh(hit.at, RECORD_TTL_MS)) return hit.call
  const { data, error } = await db
    .from('fix_reviews')
    .select('fix_attempt_id, verdict, completed_at')
    .eq('project_id', projectId)
    .eq('status', 'completed')
    .not('verdict', 'is', null)
    .order('completed_at', { ascending: false })
    .limit(LIKELY_HISTORY * 3)
  if (error) return null
  const latest = new Map<string, string>()
  for (const r of (data ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) if (!latest.has(r.fix_attempt_id)) latest.set(r.fix_attempt_id, r.verdict)
  const ids = [...latest.keys()].slice(0, LIKELY_HISTORY)
  const files = new Map<string, string[]>()
  if (ids.length) {
    const { data: a, error: aErr } = await db.from('fix_attempts').select('id, files_changed').in('id', ids)
    if (aErr) return null
    for (const x of (a ?? []) as Array<{ id: string; files_changed: unknown }>) {
      files.set(x.id, Array.isArray(x.files_changed) ? x.files_changed.filter((f): f is string => typeof f === 'string') : [])
    }
  }
  const rows: FixRecordRow[] = ids.map((id) => {
    const r = heldRiskOf(files.get(id) ?? [])
    return { held: isHeldVerdict(latest.get(id)), riskyForPerson: r.isHigh && (r.unknownRisk || (r.tier ?? 1) <= 2) }
  })
  const call = likelyNeedsPerson(rows)
  recordCache.set(projectId, { at: Date.now(), call })
  return call
}

/** A wait, recorded for Home ("Waiting for your time"). Best effort: a failed write never blocks. */
async function recordWait(db: Db, projectId: string, reportId: string): Promise<void> {
  const now = new Date().toISOString()
  await db.from('attention_waits').upsert({ project_id: projectId, report_id: reportId, last_at: now }, { onConflict: 'project_id,report_id' }).then(() => undefined, () => undefined)
}

/** The report's fix started: it no longer waits. Best effort. */
export async function clearAttentionWait(db: Db, projectId: string, reportId: string): Promise<void> {
  await db.from('attention_waits').delete().eq('project_id', projectId).eq('report_id', reportId).then(() => undefined, () => undefined)
}

const UNREADABLE = 'Waiting for your time: Mushi Mushi could not read your weekly reading time or what waits for you, so it starts no fix that is likely to need you now. It tries again on the next run.'

/** The verdict for one app's next automatic fix, without recording anything. */
async function verdictFor(db: Db, projectId: string): Promise<{ verdict: AttentionVerdict; owner: string | null }> {
  const owner = await ownerOf(db, projectId)
  if (owner === undefined) return { verdict: { allowed: false, brake: 'attention_budget', reason: UNREADABLE }, owner: null }
  if (owner === null) return { verdict: { allowed: true, why: 'no_budget' }, owner }
  const budget = await readBudget(db, owner)
  if (budget === undefined) return { verdict: { allowed: false, brake: 'attention_budget', reason: UNREADABLE }, owner }
  if (budget === null) return { verdict: { allowed: true, why: 'no_budget' }, owner }
  // No record (unreadable): unknown is never low.
  const likely = (await appRecord(db, projectId)) ?? { likely: true, basis: 'its record could not be read', needed: 0, of: 0 }
  if (!likely.likely) return { verdict: { allowed: true, why: 'unlikely' }, owner }
  const debt = await ownerDebt(db, owner)
  return { verdict: attentionVerdict({ budget, debt: debt?.minutes ?? null, likely }), owner }
}

/** Reserve a let-through fix's reading time in the owner's cached debt. */
function reserve(owner: string | null): void {
  if (!owner) return
  const hit = debtCache.get(owner)
  if (hit) debtCache.set(owner, { at: hit.at, debt: { ...hit.debt, minutes: hit.debt.minutes + FIX_READ_FLOOR_MINUTES } })
}

/**
 * The budget's gate for one report Mushi Mushi would fix on its own (never a person's "Fix it").
 * Off unless the app has the release flag. A wait is recorded for Home.
 */
export async function attentionBrake(db: Db, projectId: string, reportId: string): Promise<AttentionVerdict> {
  if (!(await attentionOn(db, projectId))) return { allowed: true, why: 'no_budget' }
  const { verdict, owner } = await verdictFor(db, projectId)
  if (!verdict.allowed) await recordWait(db, projectId, reportId)
  else if (verdict.why === 'within') reserve(owner)
  return verdict
}

/**
 * A lane's own picks (never its queue): all wait or none, since the call is the app's record. Writes
 * the waits; `started()` reserves the reading time once a pick is claimed.
 */
export async function attentionForLane(db: Db, projectId: string, reportIds: readonly string[]): Promise<{ held: Set<string>; reason: string | null; started: () => void }> {
  const none = { held: new Set<string>(), reason: null, started: () => {} }
  if (reportIds.length === 0 || !(await attentionOn(db, projectId))) return none
  const { verdict, owner } = await verdictFor(db, projectId)
  if (verdict.allowed) return { ...none, started: verdict.why === 'within' ? () => reserve(owner) : () => {} }
  await Promise.all(reportIds.slice(0, 20).map((id) => recordWait(db, projectId, id)))
  return { held: new Set(reportIds), reason: verdict.reason, started: () => {} }
}

/** What the console shows: the person's budget, their debt and the fixes waiting, for one app's page. */
export interface AttentionSummary {
  /** The release flag is on for this app (the gate acts); off, the debt is shown and nothing waits. */
  gateOn: boolean
  budgetMinutes: number | null
  debt: OwnerDebt | null
  /** Automatic fixes that waited for the owner's time in the last day, on this app. Null: not read. */
  waiting: number | null
  /** The app's record, said in words ("21 of the last 30 reviewed fixes needed a person"). */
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
}
