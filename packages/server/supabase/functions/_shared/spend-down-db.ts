/**
 * FILE: packages/server/supabase/functions/_shared/spend-down-db.ts
 * PURPOSE: The spend-down reads the worker and the status route share: the
 *          apps a key pays for (own, organization or universal scope, ADR
 *          0031), how many dispatches it started today, an
 *          app's recent yield (the stop-loss samples), and the runs behind a
 *          key's scoreboard. Rules live in spend-down.ts; this file only reads.
 */

import { allowsAutomaticFixes, effectiveAutofixMode } from './autofix-mode.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { canReach, loadCursorReach, repoKey } from './cursor-repo-reach.ts'
import { checkCursorKeyRef } from './cursor-key-check.ts'
import type { CursorPool } from './cursor-usage.ts'
import { countOpenFixPrs, decideOpenPrCap, type BrakeVerdict, type OpenFixPrRow } from './autofix-brakes.ts'
import {
  classifySpendDownRun,
  SPEND_DOWN_SAMPLE_MAX_AGE_DAYS,
  SPEND_DOWN_SCOREBOARD_DAYS,
  spendDownOutrankNote,
  spendDownProjectIds,
  type CursorPoolKey,
  type SpendDownKey,
  type SpendDownRunRow,
  type SpendDownYieldSamples,
} from './spend-down.ts'
import { organizationOwnersByOrg, ownerUserColumnReady, withOwnerUserColumn } from './byok-scope.ts'

/**
 * Newest spend-down dispatches of one app the stop-loss reads (inside the
 * 14-day age limit). At the 2026-10-21 rates (60% open a PR) 150 runs hold
 * about 90 PRs, over the 40 reviews and 40 finished runs the rules read.
 */
const YIELD_JOB_LOOKBACK = 150
/** Ids per `in.(…)` filter: 100 uuids is about 3.7 KB of URL. */
const IN_CHUNK = 100
/** PostgREST max_rows on Supabase. */
const PAGE = 1000
/** 200 fixes a day (the daily-limit maximum) × 7 days fits in 2 pages; 10 is a guard. */
const MAX_PAGES = 10

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

interface JobRow {
  id: string
  project_id: string
  status: string | null
  pr_url: string | null
  fix_attempt_id: string | null
  created_at: string
  dispatch_metadata?: Record<string, unknown> | null
}

interface AttemptRow {
  id: string
  status: string | null
  pr_url: string | null
  failure_category: string | null
  merged_at?: string | null
  /** Shipped inside a batch with its diff unchanged (2026-12-05). */
  shipped_as_is?: boolean | null
  llm_model?: string | null
  /** ADR 0035: set when the fix regressed after a Mushi merge. */
  regressed_at?: string | null
}

interface ReviewRow {
  fix_attempt_id: string
  verdict: string | null
  reviewed_at?: string | null
  cost_usd?: number | string | null
}

async function readByIds<T>(
  db: SupabaseClient,
  table: string,
  columns: string,
  column: string,
  ids: string[],
  what: string,
): Promise<T[]> {
  if (ids.length === 0) return []
  const results = await Promise.all(
    chunks(ids, IN_CHUNK).map((part) => db.from(table).select(columns).in(column, part)),
  )
  const out: T[] = []
  for (const { data, error } of results) {
    if (error) throw new Error(`spend-down: ${what} read failed: ${error.message}`)
    out.push(...((data ?? []) as T[]))
  }
  return out
}

/**
 * The yield read of attempts, with `regressed_at` (ADR 0035). Before that
 * migration is applied the column does not exist (42703): read without it,
 * so the stop-loss keeps working on the reviews alone.
 */
async function yieldAttempts(db: SupabaseClient, ids: string[]): Promise<AttemptRow[]> {
  try {
    return await readByIds<AttemptRow>(db, 'fix_attempts', 'id, status, pr_url, failure_category, regressed_at', 'id', ids, 'yield attempts')
  } catch (err) {
    if (!/regressed_at/.test(err instanceof Error ? err.message : String(err))) throw err
    return readByIds<AttemptRow>(db, 'fix_attempts', 'id, status, pr_url, failure_category', 'id', ids, 'yield attempts')
  }
}

/**
 * The stop-loss samples of one app: its spend-down runs (any key, never a
 * manual or auto-fix dispatch) dispatched in the last 14 days and after its
 * last Resume (`resetAt`), newest first, each with where it ended and the
 * Opus verdict of its PR.
 */
export async function projectYieldSamples(
  db: SupabaseClient,
  projectId: string,
  now: Date,
  resetAt: string | null = null,
): Promise<SpendDownYieldSamples> {
  const ageCutoff = new Date(now.getTime() - SPEND_DOWN_SAMPLE_MAX_AGE_DAYS * 86_400_000).toISOString()
  const since = resetAt && resetAt > ageCutoff ? resetAt : ageCutoff
  const { data, error } = await db
    .from('fix_dispatch_jobs')
    .select('id, project_id, status, pr_url, fix_attempt_id, created_at, dispatch_metadata')
    .eq('project_id', projectId)
    .eq('dispatch_metadata->>source', 'spend_down')
    // gte: after a probe-driven resume the reset is the first resuming
    // probe's dispatch time, and that probe is evidence for the new window.
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(YIELD_JOB_LOOKBACK)
  if (error) throw new Error(`spend-down: yield dispatch read failed: ${error.message}`)
  const jobs = (data ?? []) as JobRow[]
  const attemptIds = jobs.map((j) => j.fix_attempt_id).filter((id): id is string => !!id)
  const [attempts, reviews] = await Promise.all([
    yieldAttempts(db, attemptIds),
    readByIds<ReviewRow>(db, 'fix_reviews', 'fix_attempt_id, verdict, reviewed_at', 'fix_attempt_id', attemptIds, 'yield reviews'),
  ])
  const attemptById = new Map(attempts.map((a) => [a.id, a]))
  const reviewByAttempt = new Map(reviews.map((r) => [r.fix_attempt_id, r]))
  return {
    runs: jobs.map((j) => {
      const review = j.fix_attempt_id ? reviewByAttempt.get(j.fix_attempt_id) ?? null : null
      return {
        at: j.created_at,
        outcome: classifySpendDownRun(j, j.fix_attempt_id ? attemptById.get(j.fix_attempt_id) ?? null : null),
        verdict: review?.verdict ?? null,
        reviewedAt: review?.reviewed_at ?? null,
        probe: j.dispatch_metadata?.spend_down_probe === true,
        regressedAt: (j.fix_attempt_id ? attemptById.get(j.fix_attempt_id)?.regressed_at : null) ?? null,
      }
    }),
  }
}

/** One read of each app's samples per tick or request (an app can come up under several keys). */
export type SpendDownYieldCache = Map<string, Promise<SpendDownYieldSamples>>

export function cachedYieldSamples(
  cache: SpendDownYieldCache,
  db: SupabaseClient,
  projectId: string,
  now: Date,
  resetAt: string | null,
): Promise<SpendDownYieldSamples> {
  const id = `${projectId}\u0000${resetAt ?? ''}`
  let hit = cache.get(id)
  if (!hit) {
    hit = projectYieldSamples(db, projectId, now, resetAt)
    // A failed read is not cached, so the next caller retries.
    hit.catch(() => cache.delete(id))
    cache.set(id, hit)
  }
  return hit
}

/**
 * Persist a probe-driven resume as the app's stop-loss reset (service role),
 * so the next tick's window starts at the resuming probes. Returns the error
 * text, or null; before the migration the column is missing and the caller
 * relies on the reset it also carries in the tick summary.
 */
export async function writeStopLossReset(db: SupabaseClient, projectId: string, resetAt: string): Promise<string | null> {
  const { error } = await db
    .from('project_settings')
    .update({ spend_down_stop_loss_reset_at: resetAt })
    .eq('project_id', projectId)
  return error ? error.message : null
}

/** How long one tick may hold a key (the cron runs every 10 minutes). */
export const SPEND_DOWN_TICK_LEASE_MS = 9 * 60_000

/**
 * Claim a key for one tick, so two overlapping runs cannot both dispatch on
 * it (double probes, double-spent daily limit). A conditional update on
 * `byok_keys.spend_down_claimed_until`: it succeeds only when no other tick
 * holds an unexpired lease. A transaction-scoped advisory lock would not do:
 * each PostgREST request is its own transaction, so the lock would be gone
 * before the dispatches. Before the migration adds the column the claim
 * reports 'unsupported' and the caller proceeds (the cron is single-flight
 * in practice).
 */
export async function claimKeyTick(
  db: SupabaseClient,
  keyId: string,
  now: Date,
): Promise<'claimed' | 'busy' | 'unsupported'> {
  const { data, error } = await db
    .from('byok_keys')
    .update({ spend_down_claimed_until: new Date(now.getTime() + SPEND_DOWN_TICK_LEASE_MS).toISOString() })
    .eq('id', keyId)
    .or(`spend_down_claimed_until.is.null,spend_down_claimed_until.lt.${now.toISOString()}`)
    .select('id')
  if (error) return 'unsupported'
  return Array.isArray(data) && data.length > 0 ? 'claimed' : 'busy'
}

/**
 * When each app was last resumed by hand (`project_settings.
 * spend_down_stop_loss_reset_at`). Fails open to "never": before the
 * migration adds the column the read errors, and the stop-loss then simply
 * uses the 14-day age limit.
 */
export async function stopLossResets(
  db: SupabaseClient,
  projectIds: string[],
): Promise<{ resets: Map<string, string>; error: string | null }> {
  const resets = new Map<string, string>()
  if (projectIds.length === 0) return { resets, error: null }
  const { data, error } = await db
    .from('project_settings')
    .select('project_id, spend_down_stop_loss_reset_at')
    .in('project_id', projectIds)
  if (error) return { resets, error: error.message }
  for (const row of (data ?? []) as Array<{ project_id: string; spend_down_stop_loss_reset_at?: string | null }>) {
    if (row.spend_down_stop_loss_reset_at) resets.set(row.project_id, row.spend_down_stop_loss_reset_at)
  }
  return { resets, error: null }
}

function utcDay(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10)
}

/**
 * Every spend-down run one key paid for in the last `days` days, joined to
 * its attempt (outcome, merged, model) and its AI review (verdict, cost).
 * Reads existing tables only; the rollup is spendDownScoreboard().
 */
export async function keyScoreboardRuns(
  db: SupabaseClient,
  keyId: string,
  now: Date,
  days: number = SPEND_DOWN_SCOREBOARD_DAYS,
): Promise<SpendDownRunRow[]> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString()
  const jobs: JobRow[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await db
      .from('fix_dispatch_jobs')
      .select('id, project_id, status, pr_url, fix_attempt_id, created_at, dispatch_metadata')
      .eq('dispatch_metadata->>spend_down_key_id', keyId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) throw new Error(`spend-down: scoreboard dispatch read failed: ${error.message}`)
    const rows = (data ?? []) as JobRow[]
    jobs.push(...rows)
    if (rows.length < PAGE) break
  }
  const attemptIds = jobs.map((j) => j.fix_attempt_id).filter((id): id is string => !!id)
  const [attempts, reviews] = await Promise.all([
    readByIds<AttemptRow>(
      db,
      'fix_attempts',
      'id, status, pr_url, failure_category, merged_at, shipped_as_is, llm_model',
      'id',
      attemptIds,
      'scoreboard attempts',
    ),
    readByIds<ReviewRow>(db, 'fix_reviews', 'fix_attempt_id, verdict, cost_usd', 'fix_attempt_id', attemptIds, 'scoreboard reviews'),
  ])
  const attemptById = new Map(attempts.map((a) => [a.id, a]))
  const reviewByAttempt = new Map(reviews.map((r) => [r.fix_attempt_id, r]))
  return jobs.map((j) => {
    const attempt = j.fix_attempt_id ? attemptById.get(j.fix_attempt_id) ?? null : null
    const review = j.fix_attempt_id ? reviewByAttempt.get(j.fix_attempt_id) ?? null : null
    const outcome = classifySpendDownRun(j, attempt)
    const override = j.dispatch_metadata?.model_override
    const cost = review?.cost_usd == null ? null : Number(review.cost_usd)
    return {
      keyId,
      projectId: j.project_id,
      // The model the dispatch asked for, so a run groups the same before and after it finishes.
      model: (typeof override === 'string' && override.trim()) || attempt?.llm_model?.trim() || 'app default',
      day: utcDay(j.created_at),
      outcome,
      noPrVerdict: outcome === 'no_pr_verdict' ? attempt?.failure_category ?? null : null,
      verdict: review?.verdict ?? null,
      // Per model, an engineering record: its own merge, or a batch that carried it unchanged (2026-12-05).
      merged: !!attempt?.merged_at || attempt?.shipped_as_is === true,
      latestReviewCostUsd: cost != null && Number.isFinite(cost) ? cost : null,
    }
  })
}

function utcDayStart(now: Date): string {
  const d = new Date(now)
  d.setUTCHours(0, 0, 0, 0)
  return d.toISOString()
}

/**
 * Dispatches this key started today (UTC) that were not skipped. A job fix-worker skipped (a brake,
 * a gate, the code in another repo) started no agent and spent nothing, so it does not use the
 * key's daily limit: on 2026-12-16 a key's 60 were used by 38 skips, and it spent nothing for the
 * rest of the day. `projectIds` limits the count to those apps: a universal key's non-owner sees
 * only their own organization's share (ADR 0031).
 */
export async function keyDispatchesToday(
  db: SupabaseClient,
  keyId: string,
  now: Date,
  projectIds?: string[],
): Promise<number> {
  let query = db
    .from('fix_dispatch_jobs')
    .select('id', { count: 'exact', head: true })
    .eq('dispatch_metadata->>spend_down_key_id', keyId)
    .gte('created_at', utcDayStart(now))
    .neq('status', 'skipped')
  if (projectIds) query = query.in('project_id', projectIds)
  const { count, error } = await query
  if (error) throw new Error(`spend-down: could not count today's dispatches: ${error.message}`)
  return count ?? 0
}

/**
 * The open-PR brake (autofix-brakes.ts decideOpenPrCap) as fix-worker applies it to an automatic fix
 * (fix-gates.ts autofixBrakeVerdict), read before spend-down creates a job: a job the brake refuses
 * is created, skipped at once, and used the key's daily limit (2026-12-16). Same reads: the app's
 * autofix_max_open_prs (missing column = the default cap) and its unmerged fix PRs. An unreadable
 * count refuses, as fix-worker does (a failed read is never "0 open").
 */
export async function openPrBrake(db: SupabaseClient, projectId: string): Promise<BrakeVerdict> {
  let cap: number | null | undefined
  const first = await db.from('project_settings').select('autofix_max_open_prs').eq('project_id', projectId).maybeSingle()
  const err = first.error as { code?: string; message: string } | null
  if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_max_open_prs/.test(err.message))) cap = undefined
  else if (err) return { allowed: false, brake: 'open_pr_cap', reason: 'Skipped: could not read the open-PR limit; the next tick tries again.' }
  else {
    const raw = (first.data as { autofix_max_open_prs?: unknown } | null)?.autofix_max_open_prs
    cap = raw === undefined ? undefined : typeof raw === 'number' ? raw : null
  }
  const { data, error } = await db
    .from('fix_attempts')
    .select('pr_url, pr_number, pr_state, merged_at, status')
    .eq('project_id', projectId)
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .limit(1000)
  if (error) return { allowed: false, brake: 'open_pr_cap', reason: 'Skipped: could not count the Mushi Mushi fixes waiting for review; the next tick tries again.' }
  return decideOpenPrCap(countOpenFixPrs((data ?? []) as unknown as OpenFixPrRow[]), cap)
}

/**
 * Whether Cursor still takes an app's Integrations key
 * (`project_settings.cursor_api_key_ref`): false when the ref holds no key or
 * Cursor refuses it (401/403 from /v1/me), the two cases where a dispatch
 * goes on the pool without it (cursor-keys.ts). Any other answer, or none,
 * counts as alive. Read again after 15 minutes (cursor-key-check.ts, which
 * also gives the console the four answers behind this yes/no).
 * @internal Exported for tests.
 */
export async function cursorLegacyKeyAlive(
  db: SupabaseClient,
  ref: string,
  o: { fetchFn?: typeof fetch; nowMs?: number } = {},
): Promise<boolean> {
  const answer = await checkCursorKeyRef(db, ref, o)
  return answer !== 'refused' && answer !== 'empty'
}

/**
 * The apps a key pays for (spendDownProjectIds). Candidate apps: the key's own
 * app, its organization's apps, or, for a universal key (ADR 0031), the apps
 * of every organization where its owner has role owner.
 */
export async function keyProjects(
  db: SupabaseClient,
  key: SpendDownKey,
  /** `legacyAlive`: tests; the real check asks Cursor (cursorLegacyKeyAlive). `handover`: the pool this
   *  key's tick spends, so an app whose first key used its cap of it comes to this key (spendDownProjectIds). */
  o: { legacyAlive?: (ref: string) => Promise<boolean>; handover?: { pool: CursorPool; now: Date } } = {},
): Promise<{
  ids: string[]
  settings: Map<string, Record<string, unknown>>
  /** Why this key pays for nothing, when Mushi can say: another key of the same scope is first, its
   *  Cursor account cannot reach the repo, or the apps it would pay for draft fixes only when asked. */
  idleNote: string | null
  idleKind?: SpendDownIdleKind | null
}> {
  let projectQuery
  if (key.project_id) {
    projectQuery = db.from('projects').select('id, organization_id').eq('id', key.project_id)
  } else if (key.organization_id) {
    projectQuery = db.from('projects').select('id, organization_id').eq('organization_id', key.organization_id)
  } else if (key.owner_user_id) {
    const { data: owned, error: ownedErr } = await db
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', key.owner_user_id)
      .eq('role', 'owner')
    if (ownedErr) throw new Error(`spend-down: organization_members read failed: ${ownedErr.message}`)
    const ownedOrgIds = ((owned ?? []) as Array<{ organization_id: string }>).map((r) => r.organization_id)
    if (ownedOrgIds.length === 0) return { ids: [], settings: new Map(), idleNote: null }
    projectQuery = db.from('projects').select('id, organization_id').in('organization_id', ownedOrgIds)
  } else {
    return { ids: [], settings: new Map(), idleNote: null }
  }
  const { data: projectRows, error } = await projectQuery
  if (error) throw new Error(`spend-down: projects read failed: ${error.message}`)
  const projects = (projectRows ?? []) as Array<{ id: string; organization_id: string | null }>
  const allIds = projects.map((p) => p.id)
  if (allIds.length === 0) return { ids: [], settings: new Map(), idleNote: null }
  const orgIds = [...new Set(projects.map((p) => p.organization_id).filter((o): o is string => !!o))]
  // Before migration 20261021051628 there are no universal keys to weigh.
  const columnReady = await ownerUserColumnReady(db)
  const ownersByOrg = columnReady ? await organizationOwnersByOrg(db, orgIds) : new Map<string, string[]>()
  const ownerIds = [...new Set([...ownersByOrg.values()].flat())]
  if (key.owner_user_id && !ownerIds.includes(key.owner_user_id)) {
    // Its owner no longer owns any of these organizations: it serves none.
    return { ids: [], settings: new Map(), idleNote: null }
  }

  // Every Cursor key that could win for these apps: their own, their
  // organization's shared ones and their owners' universal ones (the same rows
  // resolveCursorApiKey reads).
  const filters = [`project_id.in.(${allIds.join(',')})`]
  if (orgIds.length > 0) filters.push(`organization_id.in.(${orgIds.join(',')})`)
  if (ownerIds.length > 0) filters.push(`owner_user_id.in.(${ownerIds.join(',')})`)
  // autofix_mode (the dial, migration 20261130181500) is read when it exists;
  // before that the dial falls back to autofix_enabled.
  const SETTINGS_COLUMNS = 'project_id, autofix_enabled, autofix_max_spend_usd, autofix_max_dispatches_per_day, autofix_approval_cost_threshold_usd, autofix_max_concurrent, cursor_api_key_ref'
  const readSettings = async () => {
    const withMode = await db.from('project_settings').select(`${SETTINGS_COLUMNS}, autofix_mode`).in('project_id', allIds)
    const err = withMode.error as { code?: string; message: string } | null
    if (err && (err.code === '42703' || err.code === 'PGRST204' || /autofix_mode/.test(err.message))) {
      return db.from('project_settings').select(SETTINGS_COLUMNS).in('project_id', allIds)
    }
    return withMode
  }
  const [settingsRes, reposRes, keysRes] = await Promise.all([
    readSettings(),
    db.from('project_repos').select('project_id, repo_url, is_primary').in('project_id', allIds),
    db
      .from('byok_keys')
      .select(withOwnerUserColumn('id, label, project_id, organization_id, priority, status, test_status, exhausted_until, spend_down_enabled, usage_reading, usage_cap_first, usage_cap_other', columnReady))
      .eq('provider_slug', 'cursor')
      .or(filters.join(',')),
  ])
  if (settingsRes.error) throw new Error(`spend-down: project_settings read failed: ${settingsRes.error.message}`)
  if (reposRes.error) throw new Error(`spend-down: project_repos read failed: ${reposRes.error.message}`)
  if (keysRes.error) throw new Error(`spend-down: byok_keys read failed: ${keysRes.error.message}`)

  const settings = new Map<string, Record<string, unknown>>()
  for (const s of (settingsRes.data ?? []) as Array<Record<string, unknown>>) settings.set(String(s.project_id), s)
  const withRepo = new Set(((reposRes.data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id))
  // An Integrations key Cursor refuses is not the app's first key: dispatch
  // skips it (cursor-keys.ts), so the shared key pays and spend-down must
  // count the app for it. Counting a dead key left such apps unserved.
  const alive = o.legacyAlive ?? ((ref: string) => cursorLegacyKeyAlive(db, ref))
  const liveLegacy = new Set<string>()
  await Promise.all(
    projects.map(async (p) => {
      const ref = settings.get(p.id)?.cursor_api_key_ref
      if (typeof ref !== 'string' || ref.trim() === '') return
      if (await alive(ref).catch(() => true)) liveLegacy.add(p.id)
    }),
  )
  const legacy = (id: string) => liveLegacy.has(id)

  const pool = (keysRes.data ?? []) as unknown as Array<CursorPoolKey & { label?: string | null }>
  const askOnly = new Set(projects.filter((p) => effectiveAutofixMode(settings.get(p.id)) === 'on_request').map((p) => p.id))
  const candidates = projects.map((p) => ({
    id: p.id,
    organization_id: p.organization_id,
    // Spend-down starts fixes on its own, so only the dial's "confident"
    // position lets it in (ADR 0075 §5); "when I ask" projects are left out.
    autofix_enabled: allowsAutomaticFixes(effectiveAutofixMode(settings.get(p.id))),
    has_repo: withRepo.has(p.id),
    has_legacy_key: legacy(p.id),
    org_owner_ids: p.organization_id ? (ownersByOrg.get(p.organization_id) ?? []) : [],
  }))
  // A key whose Cursor account cannot reach an app's primary repo is passed over for that app
  // (cursor-repo-reach.ts), so another key serves it and this one never starts a failing fix.
  const reach = await loadCursorReach(db, pool.map((k) => k.id))
  const repoRows = (reposRes.data ?? []) as Array<{ project_id: string; repo_url: string | null; is_primary: boolean | null }>
  const primaryRepo = (projectId: string) => {
    const rows = repoRows.filter((r) => r.project_id === projectId && r.repo_url)
    return (rows.find((r) => r.is_primary) ?? rows[0])?.repo_url ?? null
  }
  const reaches = (keyId: string, projectId: string) => canReach(reach.get(keyId) ?? null, primaryRepo(projectId)) !== false
  const ids = spendDownProjectIds(key, candidates, pool, reaches, o.handover)
  const blockedRepos = candidates
    .filter((p) => p.autofix_enabled && p.has_repo && !reaches(key.id, p.id))
    .map((p) => repoKey(primaryRepo(p.id)))
    .filter((r): r is string => !!r)
  const reachNote = ids.length === 0 && blockedRepos.length > 0
    ? `This key's Cursor account cannot reach ${blockedRepos[0]}${blockedRepos.length > 1 ? ` and ${blockedRepos.length - 1} more` : ''}. Connect GitHub in Cursor.`
    : null
  if (ids.length > 0) return { ids, settings, idleNote: null, idleKind: null }
  if (reachNote) return { ids, settings, idleNote: reachNote, idleKind: 'reach' }
  // Since 2026-12-05 an app whose dial nobody set drafts fixes only when asked, so a key that
  // would pay for it spends nothing. Say so, instead of an empty list.
  const askedOnly = askOnly.size === 0
    ? []
    : spendDownProjectIds(key, candidates.map((p) => (askOnly.has(p.id) ? { ...p, autofix_enabled: true } : p)), pool, reaches)
  if (askedOnly.length > 0) return { ids, settings, idleNote: spendDownDialNote(askedOnly.length), idleKind: 'dial' }
  const outrank = spendDownOutrankNote(key.id, candidates, pool)
  return { ids, settings, idleNote: outrank, idleKind: outrank ? 'outranked' : null }
}

export type SpendDownIdleKind = 'outranked' | 'reach' | 'dial'

/** The idle line for a key whose apps draft fixes only when someone asks. */
export function spendDownDialNote(apps: number): string {
  const which = apps === 1 ? 'The app this key would pay for drafts' : `The ${apps} apps this key would pay for draft`
  const where = apps === 1 ? 'that app' : 'each app it should spend on'
  return `${which} a fix only when you ask, so the key spends nothing on its own. To let it, set Settings > General > Fixes to "Draft fixes for confident diagnoses" on ${where}.`
}
