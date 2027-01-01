// ============================================================
// reputation.ts
//
// Points + reputation for both the legacy device-level
// (reporter_token_hash → reporter_reputation) and the new
// org-level (end_user_id → end_user_points) pipelines.
//
// The POINT_TABLE is now DB-driven: a project's reward_rules row
// comes first, then the team's row for all its projects (no
// project_id). When no DB rule exists for
// an action the legacy hardcoded fallback is used so existing
// projects keep working without migration overhead. A rule that
// is off gives nothing: it does not bring the fallback back.
// ============================================================

import type { PostgrestError, SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { dbDiagnosticMessage, logDbFailure } from './error-codes.ts'
import { createNotification, buildNotificationMessage } from './notifications.ts'
import { readProjectOrganizationId } from './project-org.ts'
import { evaluateTier } from './tier-evaluator.ts'
import { mayEarn, reportCameWithNo, reporterDeclinedRewards, REWARDS_CONSENT_COLUMNS, rewardsAnswer, type RewardsConsentRow } from './rewards-consent.ts'

const rlog = log.child('reputation')

// ──────────────────────────────────────────────────────────────
// Legacy hardcoded fallback (used when no reward_rules row found)
// ──────────────────────────────────────────────────────────────
// `maxPerDay` caps the actions an app's client sends (POST /v1/sdk/activity
// runs on the public SDK key) when the project has no reward_rules row for
// them; a row, even one with no cap, replaces the default.
const LEGACY_POINT_TABLE: Record<string, { base: number; useMultiplier: boolean; maxPerDay?: number }> = {
  submit:              { base: 10,  useMultiplier: true },
  confirmed:           { base: 50,  useMultiplier: false },
  fixed:               { base: 25,  useMultiplier: false },
  first_on_component:  { base: 15,  useMultiplier: true },
  screenshot:          { base: 5,   useMultiplier: false },
  element_select:      { base: 5,   useMultiplier: false },
  dismissed:           { base: -5,  useMultiplier: false },
  // New actions added by the rewards program (P1)
  report_submit:       { base: 10,  useMultiplier: true },
  report_confirmed:    { base: 50,  useMultiplier: false },
  report_fixed:        { base: 25,  useMultiplier: false },
  report_dismissed:    { base: -5,  useMultiplier: false },
  comment_posted:      { base: 8,   useMultiplier: false, maxPerDay: 30 },
  screen_view_unique_per_day: { base: 2, useMultiplier: false, maxPerDay: 50 },
  // The web SDK stops at 60 minutes a day on its own.
  session_minute:      { base: 1,   useMultiplier: false, maxPerDay: 60 },
  dom_screenshot_attached: { base: 5, useMultiplier: false, maxPerDay: 20 },
  element_selected:    { base: 5,   useMultiplier: false, maxPerDay: 50 },
  first_on_component_sdk: { base: 15, useMultiplier: true, maxPerDay: 10 },
  // Canonical dotted actions used by the report ingest + triage pipeline (D1).
  // Present as legacy fallbacks so incentives work with zero console config;
  // a project can override the base/cap via a reward_rules row of the same name.
  'report.submitted':  { base: 10,  useMultiplier: true },
  'report.triaged':    { base: 50,  useMultiplier: false },
}

// In-memory rule cache: projectId → { action → rule_row }. 60-second TTL.
const ruleCache = new Map<string, { rules: Map<string, RuleRow>; expiresAt: number }>()

interface RuleRow {
  id: string
  enabled: boolean
  base_points: number
  max_per_day: number | null
  max_per_user_lifetime: number | null
  multiplier_eligible: boolean
  requires_jwt_verification: boolean
}

/**
 * The rules that count for an app, by action: its own row, else the team's row for all apps. An app's
 * own rule that is off still comes before the team's. Without a project: the team's rows alone.
 */
export async function readRewardRules<T extends { action: string }>(
  db: SupabaseClient,
  organizationId: string,
  projectId: string | null,
  columns = '*',
): Promise<{ data: T[]; error: PostgrestError | null }> {
  const ofTeam = () => db.from('reward_rules').select(columns).eq('organization_id', organizationId)
  const [own, all] = await Promise.all([
    projectId ? ofTeam().eq('project_id', projectId) : { data: [], error: null },
    ofTeam().is('project_id', null),
  ])
  const error = own.error ?? all.error
  if (error) return { data: [], error }
  const rules = (own.data ?? []) as unknown as T[]
  const named = new Set(rules.map((r) => r.action))
  const rest = ((all.data ?? []) as unknown as T[]).filter((r) => !named.has(r.action))
  return { data: [...rules, ...rest].sort((a, b) => a.action.localeCompare(b.action)), error: null }
}

async function loadProjectRules(
  db: SupabaseClient,
  projectId: string,
): Promise<Map<string, RuleRow>> {
  const now = Date.now()
  const cached = ruleCache.get(projectId)
  if (cached && cached.expiresAt > now) return cached.rules

  const read = async () => {
    const { organizationId, error } = await readProjectOrganizationId(db, projectId)
    return organizationId
      ? await readRewardRules<RuleRow & { action: string }>(db, organizationId, projectId, 'id, action, enabled, base_points, max_per_day, max_per_user_lifetime, multiplier_eligible, requires_jwt_verification')
      : { data: [], error: error ?? { message: 'the project has no team' } }
  }
  let { data, error } = await read()
  if (error) ({ data, error } = await read())

  if (error) {
    rlog.warn('load_rules_failed', { projectId, error: errorForLog(error) })
    // Return empty map — callers fall back to legacy table.
    return new Map()
  }

  const m = new Map<string, RuleRow>()
  for (const row of data) {
    m.set(row.action, row.enabled ? row : { ...row, base_points: 0 })
  }
  ruleCache.set(projectId, { rules: m, expiresAt: now + 60_000 })
  return m
}

/**
 * Base points an action awards in this project, read the same way the award
 * path reads it (the rule that counts, 0 when it is off, else the built-in
 * table), so a "you earn N points" line matches what is actually credited.
 */
export async function basePointsFor(db: SupabaseClient, projectId: string, action: string): Promise<number | null> {
  const rule = (await loadProjectRules(db, projectId)).get(action)
  if (rule) return rule.base_points
  return LEGACY_POINT_TABLE[action]?.base ?? null
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val))
}

/**
 * A reporter's score: 1 at the start and while nothing was dismissed. award_report_points_once works
 * it out the same way (20261224190000).
 * @internal Exported for tests.
 */
export function computeReputation(confirmed: number, dismissed: number): number {
  const raw = (confirmed + 1) / (confirmed + dismissed + 1)
  return clamp(raw, 0.1, 2.0)
}

interface LegacyPointAction {
  action: keyof typeof LEGACY_POINT_TABLE | string
}

/** What a report gives its reporter once, however often it is reopened, fixed or closed again. */
export type ReportAward = 'confirmed' | 'fixed' | 'dismissed'
const ONCE_PER_REPORT: ReadonlySet<string> = new Set<ReportAward>(['confirmed', 'fixed', 'dismissed'])

/**
 * Gives the reporter of a report the points of one of the three, unless the report gave them before.
 * The memory and the points are written in one step (award_report_points_once), so a failed try leaves
 * nothing behind and the next one can still pay. Returns the points given now, null when none were.
 * Somebody who said no to rewards gets none, and nothing is remembered (rewards-consent.ts).
 * Never throws: a status change must not fail over points. Without the function in the database
 * nothing is given and it is logged; there is no second way to pay.
 */
export async function awardReportPointsOnce(db: SupabaseClient, projectId: string, reportId: string, action: ReportAward): Promise<number | null> {
  try {
    if (await reporterDeclinedRewards(db, reportId)) return null
    const rule = (await loadProjectRules(db, projectId)).get(action)
    const builtIn = LEGACY_POINT_TABLE[action]!
    const { data, error } = await db.rpc('award_report_points_once', {
      p_project_id: projectId,
      p_report_id: reportId,
      p_action: action,
      p_base: rule?.base_points ?? builtIn.base,
      p_use_reputation: rule?.multiplier_eligible ?? builtIn.useMultiplier,
    })
    if (error) {
      logDbFailure(rlog, 'report_points_award_failed', error, { projectId, reportId, action, error: dbDiagnosticMessage(error.message) })
      return null
    }
    const given = data as { awarded?: boolean; points?: number } | null
    return given?.awarded === true ? given.points ?? 0 : null
  } catch (err) {
    rlog.warn('report_points_award_failed', { projectId, reportId, action, error: errorForLog(err) })
    return null
  }
}

// ──────────────────────────────────────────────────────────────
// Legacy path: device-level reporter_reputation
//
// `reportId`: the report the points are for. Its sender may have said no to
// rewards; then nothing is written and `declined` is set.
//
// One report gives up to three awards at the same moment (sent, screenshot,
// element), so the row is written only when it still holds what was read, and
// read again when it does not. One of the awards wins each round.
// ──────────────────────────────────────────────────────────────
const AWARD_TRIES = 10

export async function awardPoints(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  action: LegacyPointAction,
  reportId?: string,
): Promise<{ points: number; totalPoints: number; reputation: number; declined?: true }> {
  if (reportId && (await reporterDeclinedRewards(db, reportId))) {
    return { points: 0, totalPoints: 0, reputation: 1.0, declined: true }
  }
  // These need awardReportPointsOnce, or nobody would know that the report paid already.
  if (ONCE_PER_REPORT.has(action.action)) {
    rlog.error('award_needs_a_report', { projectId, action: action.action })
    return { points: 0, totalPoints: 0, reputation: 1.0 }
  }

  // Try DB rules first; fall back to hardcoded table.
  const dbRules = await loadProjectRules(db, projectId)
  const dbRule = dbRules.get(action.action)
  const legacyConfig = LEGACY_POINT_TABLE[action.action]

  const base = dbRule?.base_points ?? legacyConfig?.base ?? 0
  const useMultiplier = dbRule?.multiplier_eligible ?? legacyConfig?.useMultiplier ?? false

  if (base === 0 && !legacyConfig) {
    return { points: 0, totalPoints: 0, reputation: 1.0 }
  }

  for (let left = AWARD_TRIES; left > 0; left--) {
    const written = await addToReporterRow(db, projectId, reporterTokenHash, action.action, base, useMultiplier)
    if (written) return written
  }
  throw new Error(`The reporter's points changed ${AWARD_TRIES} times while they were being added`)
}

/** One try: null when somebody else wrote the row between the read and the write. */
async function addToReporterRow(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  action: string,
  base: number,
  useMultiplier: boolean,
): Promise<{ points: number; totalPoints: number; reputation: number } | null> {
  const { data: existing, error: readError } = await db
    .from('reporter_reputation')
    .select('*')
    .eq('project_id', projectId)
    .eq('reporter_token_hash', reporterTokenHash)
    .maybeSingle()
  if (readError) throw new Error(dbDiagnosticMessage(readError.message))

  const current = existing ?? {
    reputation_score: 1.0,
    total_points: 0,
    confirmed_bugs: 0,
    dismissed_reports: 0,
    total_reports: 0,
  }

  const multiplier = useMultiplier ? current.reputation_score : 1.0
  const points = Math.round(base * multiplier)

  const updates: Record<string, unknown> = {
    total_points: current.total_points + points,
    reputation_score: current.reputation_score,
  }

  if (action === 'submit' || action === 'report_submit') {
    updates.total_reports = current.total_reports + 1
  } else if (action === 'report_confirmed') {
    updates.confirmed_bugs = current.confirmed_bugs + 1
    updates.reputation_score = computeReputation(current.confirmed_bugs + 1, current.dismissed_reports)
  } else if (action === 'report_dismissed') {
    updates.dismissed_reports = current.dismissed_reports + 1
    updates.reputation_score = computeReputation(current.confirmed_bugs, current.dismissed_reports + 1)
  }

  if (existing) {
    const { data: written, error } = await db
      .from('reporter_reputation')
      .update(updates)
      .eq('id', existing.id)
      .eq('total_points', existing.total_points)
      .eq('total_reports', existing.total_reports)
      .eq('confirmed_bugs', existing.confirmed_bugs)
      .eq('dismissed_reports', existing.dismissed_reports)
      .select('id')
    if (error) throw new Error(dbDiagnosticMessage(error.message))
    if (!written?.length) return null
  } else {
    const { error } = await db.from('reporter_reputation').insert({
      project_id: projectId,
      reporter_token_hash: reporterTokenHash,
      ...updates,
    })
    // 23505: somebody else made the row first.
    if (error?.code === '23505') return null
    if (error) throw new Error(dbDiagnosticMessage(error.message))
  }

  return {
    points,
    totalPoints: updates.total_points as number,
    reputation: updates.reputation_score as number,
  }
}

export async function getReputation(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
): Promise<{ reputation: number; totalPoints: number; confirmedBugs: number; totalReports: number }> {
  const { data } = await db
    .from('reporter_reputation')
    .select('reputation_score, total_points, confirmed_bugs, total_reports')
    .eq('project_id', projectId)
    .eq('reporter_token_hash', reporterTokenHash)
    .single()

  return {
    reputation: data?.reputation_score ?? 1.0,
    totalPoints: data?.total_points ?? 0,
    confirmedBugs: data?.confirmed_bugs ?? 0,
    totalReports: data?.total_reports ?? 0,
  }
}

// ──────────────────────────────────────────────────────────────
// New path: org-level end_user_points (rewards program P1)
// ──────────────────────────────────────────────────────────────

export interface AwardActivityOptions {
  projectId: string
  organizationId: string
  endUserId: string
  action: string
  metadata?: Record<string, unknown>
  /** Reporter token hash for the legacy reporter_reputation row (optional) */
  reporterTokenHash?: string | null
  /** The report the points are for (optional): for the notification, and a no that came with it stops them. */
  reportId?: string | null
  /**
   * Whether this request proved who the end user is (host JWT or a signed
   * X-Mushi-User-Token). A rule with requires_jwt_verification awards only
   * when it is true. Left out, the end user's recorded verification
   * (end_users.jwt_verified_at) decides.
   */
  identityVerified?: boolean
}

export interface AwardActivityResult {
  pointsAwarded: number
  totalPoints: number
  rejectedReason: string | null
  tierChanged: boolean
}

/**
 * Whether an event also moves a quest: when it was accepted. Not when a daily or lifetime cap was reached,
 * the person was not verified or has not said yes. A rule that is off refuses nobody: the action was done,
 * it only gives no points of its own.
 */
export function countsAsQuestStep(award: Pick<AwardActivityResult, 'rejectedReason'>): boolean {
  return award.rejectedReason === null || award.rejectedReason === 'rule_off'
}

/** Where an app puts a report's or a comment's own words. */
const OWN_TEXT_KEYS = /^(title|summary|description|body|text|message|comment|content|note|feedback|steps|url|email|name)$/i
/** An id, a category or a severity is shorter than this; a sentence can be longer. */
const MAX_PLAIN_VALUE = 64

/**
 * Pure: the metadata an activity row keeps. For an action about a report or a
 * comment that is ids and fixed words only, never what the person wrote: the
 * report or comment holds that, and it goes when they are deleted.
 */
export function activityMetadata(action: string, metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {}
  if (!/^(report|comment)/i.test(action)) return metadata
  return Object.fromEntries(
    Object.entries(metadata).filter(
      ([key, value]) => !OWN_TEXT_KEYS.test(key) && (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= MAX_PLAIN_VALUE)),
    ),
  )
}

/**
 * Awards points for a single activity action against the end_user_points
 * system. Enforces velocity caps from reward_rules, propagates to
 * tier-evaluator, and fires the points_awarded notification.
 *
 * The person's answer about rewards comes first, for every caller: without a
 * yes only the reports they send earn points, and after a no nothing is
 * written at all, not even a refused row.
 *
 * Also keeps the legacy reporter_reputation row in sync when a
 * reporterTokenHash is supplied so existing admin views stay correct.
 */
export async function awardPointsForEndUser(
  db: SupabaseClient,
  opts: AwardActivityOptions,
): Promise<AwardActivityResult> {
  const { projectId, organizationId, endUserId, action, metadata, reporterTokenHash, reportId } = opts

  // 0. What did this person answer? A read that fails awards nothing.
  const { data: person, error: personErr } = await db
    .from('end_users')
    .select(`${REWARDS_CONSENT_COLUMNS}, jwt_verified_at`)
    .eq('id', endUserId)
    .maybeSingle()
  if (personErr) rlog.warn('consent_read_failed', { action, error: errorForLog(personErr) })
  if (personErr || !mayEarn(rewardsAnswer(person as RewardsConsentRow | null), action)) {
    return { pointsAwarded: 0, totalPoints: 0, rejectedReason: personErr ? 'consent_unread' : 'not_opted_in', tierChanged: false }
  }

  if (reportId && (await reportCameWithNo(db, reportId))) {
    return { pointsAwarded: 0, totalPoints: 0, rejectedReason: 'declined_with_report', tierChanged: false }
  }

  // 1. Load DB rule (fallback: legacy table)
  const dbRules = await loadProjectRules(db, projectId)
  const dbRule = dbRules.get(action)
  const legacyConfig = LEGACY_POINT_TABLE[action]

  const basePoints = dbRule?.base_points ?? legacyConfig?.base ?? 0
  const maxPerDay = dbRule ? dbRule.max_per_day ?? null : legacyConfig?.maxPerDay ?? null
  const maxLifetime = dbRule?.max_per_user_lifetime ?? null
  const multiplierEligible = dbRule?.multiplier_eligible ?? legacyConfig?.useMultiplier ?? false

  // A refused award is still recorded, with why (points_awarded 0).
  const reject = async (stored: string, reason: string): Promise<AwardActivityResult> => {
    await db.from('end_user_activity').insert({
      end_user_id: endUserId,
      organization_id: organizationId,
      project_id: projectId,
      action,
      points_awarded: 0,
      rule_id: dbRule?.id ?? null,
      rejected_reason: stored,
      metadata: activityMetadata(action, metadata),
    })
    return { pointsAwarded: 0, totalPoints: 0, rejectedReason: reason, tierChanged: false }
  }

  // Off: no row either, or the row would count against the daily cap once the rule is on again.
  if (dbRule && !dbRule.enabled) return { pointsAwarded: 0, totalPoints: 0, rejectedReason: 'rule_off', tierChanged: false }

  // 1b. A rule that needs a verified end user awards nothing without one.
  // Until 2026-12-16 the flag was stored and shown but never checked. Left
  // out, the end user's recorded verification decides.
  if (dbRule?.requires_jwt_verification) {
    const verified = opts.identityVerified ?? Boolean((person as { jwt_verified_at?: string | null } | null)?.jwt_verified_at)
    if (!verified) return reject('identity_unverified', 'identity_unverified')
  }

  // 2. Anti-fraud: check velocity cap
  if (maxPerDay !== null) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count } = await db
      .from('end_user_activity')
      .select('id', { count: 'exact', head: true })
      .eq('end_user_id', endUserId)
      .eq('action', action)
      .gte('created_at', since)

    if ((count ?? 0) >= maxPerDay) return reject(`daily_cap_exceeded:${maxPerDay}`, `daily_cap:${maxPerDay}`)
  }

  // 3. Anti-fraud: check lifetime cap
  if (maxLifetime !== null) {
    const { count } = await db
      .from('end_user_activity')
      .select('id', { count: 'exact', head: true })
      .eq('end_user_id', endUserId)
      .eq('action', action)
      .is('rejected_reason', null)

    if ((count ?? 0) >= maxLifetime) return reject(`lifetime_cap_exceeded:${maxLifetime}`, `lifetime_cap:${maxLifetime}`)
  }

  // 4. Compute final points (reputation multiplier applied when eligible)
  let multiplier = 1.0
  if (multiplierEligible && reporterTokenHash) {
    const rep = await getReputation(db, projectId, reporterTokenHash)
    multiplier = rep.reputation
  }
  const pointsAwarded = Math.max(0, Math.round(basePoints * multiplier))

  // 5. Persist activity row (trigger updates end_user_points)
  const { error: insertErr } = await db.from('end_user_activity').insert({
    end_user_id: endUserId,
    organization_id: organizationId,
    project_id: projectId,
    action,
    points_awarded: pointsAwarded,
    rule_id: dbRule?.id ?? null,
    metadata: activityMetadata(action, metadata),
  })

  if (insertErr) {
    // A gateway outage (Cloudflare 521 HTML on 2026-10-27) is a warn, not a
    // page; the award is simply skipped. Any coded failure stays an error
    // (MUSHI-MUSHI-SERVER-3B, 2026-10-31).
    logDbFailure(rlog, 'activity_insert_failed', insertErr, {
      endUserId,
      action,
      error: dbDiagnosticMessage(insertErr.message),
    })
    return { pointsAwarded: 0, totalPoints: 0, rejectedReason: 'insert_error', tierChanged: false }
  }

  // 6. Read updated total (denormalized, fast)
  const { data: pts } = await db
    .from('end_user_points')
    .select('total_points')
    .eq('end_user_id', endUserId)
    .single()

  const totalPoints = pts?.total_points ?? pointsAwarded

  // 7. Fire points_awarded notification (was missing — now wired)
  if (pointsAwarded > 0 && reporterTokenHash && reportId) {
    createNotification(
      db,
      projectId,
      reportId,
      reporterTokenHash,
      'points_awarded',
      {
        message: buildNotificationMessage('points_awarded', { points: pointsAwarded }),
        points: pointsAwarded,
        reportId,
      },
    ).then(undefined, (err: unknown) => rlog.warn('notification_failed', { error: errorForLog(err) }))
  }

  // 8. Also keep legacy reporter_reputation in sync
  if (reporterTokenHash) {
    awardPoints(db, projectId, reporterTokenHash, { action }).then(undefined, (err: unknown) =>
      rlog.warn('legacy_rep_sync_failed', { error: errorForLog(err) }),
    )
  }

  // 9. Evaluate tier transition
  const { tierChanged } = await evaluateTier(db, endUserId, organizationId, pointsAwarded)

  return { pointsAwarded, totalPoints, rejectedReason: null, tierChanged }
}

/** Forgets the kept rules after a save; without a project all of them, since a team-wide rule can count for every app. */
export function invalidateRuleCache(projectId?: string): void {
  if (projectId) ruleCache.delete(projectId)
  else ruleCache.clear()
}
