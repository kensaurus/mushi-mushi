import { USAGE_UNKNOWN } from './llm-cost.ts'
import { askRetriesToday } from './person-changes-db.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { readRows } from './paged-read.ts'

export interface AutofixBudgetSettings {
  autofix_max_spend_usd: number | null
  autofix_max_dispatches_per_day: number | null
  autofix_approval_cost_threshold_usd: number | null
}

/**
 * Who started a dispatch. The auto-fix caps exist to stop Mushi spending on
 * its own; a human pressing "Dispatch" in the console, CLI, MCP, Slack, a
 * voice confirmation or a Linear delegation has already decided to spend.
 *
 * Stored in `fix_dispatch_jobs.dispatch_metadata.trigger`. Anything that is
 * not explicitly 'manual' is treated as automatic, so a path that forgets to
 * label itself is capped rather than silently uncapped.
 */
export type DispatchTrigger = 'manual' | 'automatic'

export function dispatchTrigger(meta: unknown): DispatchTrigger {
  const trigger = (meta as { trigger?: unknown } | null | undefined)?.trigger
  return trigger === 'manual' ? 'manual' : 'automatic'
}

/**
 * True for a child job queued by fix-worker's cross-repo fan-out. Such a job
 * never fans out again: it would queue a job for the original repo, which
 * would fan out again, forever.
 *
 * A person who picks a repo (POST /v1/admin/fixes/dispatch `targetRepoId`)
 * means that repo only, so a targeted job never fans out either. The console
 * sends `targetRepoId` only for a non-primary choice; picking the primary
 * keeps the normal fan-out.
 */
export function isSiblingDispatch(dispatch: {
  coordination_id?: string | null
  dispatch_metadata?: unknown
}): boolean {
  if (dispatch.coordination_id) return true
  const meta = (dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {}
  return typeof meta.target_repo_id === 'string'
}

export interface AutofixBudgetCheck {
  allowed: boolean
  reason?: string
  requiresApproval?: boolean
  /** Why approval is needed, when it is. */
  approvalReason?: string
  trigger: DispatchTrigger
  /** Priced fix-worker LLM spend over the last 30 days (always computed). */
  spendUsd30d: number
  /** fix-worker calls in those 30 days the price catalog could not price (not in spendUsd30d). */
  unpricedCalls30d: number
  /**
   * Prior automatic dispatches today (UTC), not counting skipped ones or the
   * one being checked, plus the review follow-ups dispatched today (ADR 0032).
   */
  dispatchesToday: number
  maxSpendUsd: number | null
  maxDispatchesPerDay: number | null
  /** True when a cap is reached. A manual dispatch proceeds anyway and says so. */
  capExceeded: boolean
}

/** A budget read failed. Thrown instead of reading the failure as "$0 spent". */
export class AutofixBudgetUnavailableError extends Error {
  constructor(what: string, detail: string) {
    super(`Auto-fix budget could not be checked (${what}): ${detail}`)
    this.name = 'AutofixBudgetUnavailableError'
  }
}

/** PostgREST codes for a table that does not exist yet (before its migration). */
const FOLLOWUP_TABLE_MISSING = new Set(['42P01', 'PGRST205'])

/** How long a fix-worker call counts against the spend cap. */
const SPEND_WINDOW_MS = 30 * 86_400_000

/**
 * Why an automatic fix waits while the spend cap cannot be checked. A missing
 * price can be added. Missing token counts cannot: those calls hold the cap up
 * until they leave the 30 days, so the text gives that date instead. Pure.
 */
export function uncheckableCapReason(unpricedCalls: number, uncountedAt: string[]): string {
  const calls = (n: number) => `${n} fix-worker call${n === 1 ? '' : 's'}`
  const unpriced = unpricedCalls - uncountedAt.length
  const noPrice = `${calls(unpriced)} in 30 days ${unpriced === 1 ? 'has' : 'have'} no price yet`
  if (uncountedAt.length === 0) {
    return `The auto-fix spend cap cannot be checked: ${noPrice}. Approve in console, or add the price on AI spend.`
  }
  const last = Math.max(...uncountedAt.map((at) => Date.parse(at)))
  const until = new Date(last + SPEND_WINDOW_MS).toISOString().slice(0, 10)
  const noCounts = `${calls(uncountedAt.length)} came back without token counts, so the cost is unknown`
  return `The auto-fix spend cap cannot be checked: ${noCounts}. ` +
    `This lasts until ${until} (UTC)${unpriced > 0 ? `, and ${noPrice}` : ''}. ` +
    'Approve the fixes one by one, or remove the auto-fix spend limit in Settings.'
}

export async function checkAutofixBudget(
  db: SupabaseClient,
  projectId: string,
  settings: AutofixBudgetSettings,
  opts: {
    severity?: string | null
    estimatedCostUsd?: number
    trigger: DispatchTrigger
    /**
     * The dispatch being checked. It is already a row in fix_dispatch_jobs,
     * so it is left out of the count: a cap of 3 allows 3 dispatches.
     */
    excludeDispatchId?: string
  },
): Promise<AutofixBudgetCheck> {
  const maxSpend = settings.autofix_max_spend_usd
  const maxDaily = settings.autofix_max_dispatches_per_day
  const approvalThreshold = settings.autofix_approval_cost_threshold_usd

  const since = new Date(Date.now() - SPEND_WINDOW_MS).toISOString()
  const dayStart = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)

  const [spendRes, countRes, followupRes] = await Promise.all([
    readRows('llm_invocations', (count) => db
      .from('llm_invocations')
      .select('cost_usd, unpriced_reason, created_at', { count })
      .eq('project_id', projectId)
      .gte('created_at', since)
      .eq('function_name', 'fix-worker')),
    db
      .from('fix_dispatch_jobs')
      .select('id, status, dispatch_metadata')
      .eq('project_id', projectId)
      .gte('created_at', dayStart.toISOString())
      .limit(1000),
    // Review follow-ups (ADR 0032) start a cloud agent on their own too, so
    // each one Mushi dispatched today counts against the same daily cap.
    // dispatched_at is set only once Cursor accepted the agent.
    db
      .from('fix_review_followups')
      .select('id')
      .eq('project_id', projectId)
      .gte('dispatched_at', dayStart.toISOString())
      .limit(1000),
  ])
  // A failed read used to count as $0 / 0 dispatches, which let every
  // dispatch through behind a cap the owner believed was on.
  if (spendRes.error) throw new AutofixBudgetUnavailableError('30-day spend', spendRes.error.message)
  if (countRes.error) throw new AutofixBudgetUnavailableError('dispatches today', countRes.error.message)
  // Before the follow-up migration the table does not exist: no follow-ups.
  const followupErr = followupRes.error as { code?: string; message: string } | null
  if (followupErr && !FOLLOWUP_TABLE_MISSING.has(String(followupErr.code ?? ''))) {
    throw new AutofixBudgetUnavailableError('review changes today', followupErr.message)
  }

  // The one automatic retry of a person's ask for changes (MB-007) counts too.
  const askRetries = await askRetriesToday(db, [projectId], dayStart.toISOString()).catch((err) => {
    throw new AutofixBudgetUnavailableError('changes retried today', err instanceof Error ? err.message : String(err))
  })

  // Priced spend. An unpriced row (cost_usd NULL: no catalog price) adds no
  // dollars and is counted in unpricedCalls30d instead of reading as $0.
  let spendUsd30d = 0
  let unpricedCalls30d = 0
  const uncountedAt: string[] = []
  for (const r of (spendRes.data ?? []) as Array<{ cost_usd: unknown; unpriced_reason?: string | null; created_at: string }>) {
    const n = r.cost_usd == null ? Number.NaN : Number(r.cost_usd)
    if (Number.isFinite(n)) {
      spendUsd30d += n
      continue
    }
    unpricedCalls30d += 1
    if (r.unpriced_reason === USAGE_UNKNOWN) uncountedAt.push(r.created_at)
  }
  // Prior AUTOMATIC dispatches today (UTC). Skipped ones never ran, a
  // person's manual dispatches are not what the cap bounds, and the dispatch
  // being checked is not "prior". Sibling fan-out jobs are automatic rows of
  // the same project, so they count against the parent project's cap.
  const dispatchesToday = ((countRes.data ?? []) as Array<{ id: string; status: string; dispatch_metadata: unknown }>)
    .filter((r) =>
      r.id !== opts.excludeDispatchId &&
      r.status !== 'skipped' &&
      dispatchTrigger(r.dispatch_metadata) === 'automatic')
    .length + (followupErr ? 0 : (followupRes.data ?? []).length) + askRetries

  const spendReached = maxSpend != null && spendUsd30d >= maxSpend
  const dailyReached = maxDaily != null && dispatchesToday >= maxDaily
  const base = {
    trigger: opts.trigger,
    spendUsd30d,
    unpricedCalls30d,
    dispatchesToday,
    maxSpendUsd: maxSpend,
    maxDispatchesPerDay: maxDaily,
    capExceeded: spendReached || dailyReached,
  }

  // The approval threshold is the owner's own guard on expensive
  // high-severity fixes and applies to every dispatch, manual or not.
  const est = opts.estimatedCostUsd ?? 0
  const sev = (opts.severity ?? '').toLowerCase()
  const overThreshold =
    approvalThreshold != null &&
    est >= approvalThreshold &&
    (sev === 'high' || sev === 'critical')
  // The spend cap cannot be checked while fix-worker calls are unpriced (no
  // catalog price, or no token counts): an automatic dispatch then waits for a person instead of
  // reading the unpriced spend as $0.
  const unpricedUnderCap = opts.trigger === 'automatic' && maxSpend != null && unpricedCalls30d > 0
  const requiresApproval = overThreshold || unpricedUnderCap
  const approvalReason = overThreshold
    ? 'Estimated dispatch cost exceeds approval threshold — approve in console before PR creation.'
    : unpricedUnderCap
      ? uncheckableCapReason(unpricedCalls30d, uncountedAt)
      : undefined

  // A human asked for this fix: the spend and daily caps bound only the
  // dispatches Mushi starts on its own.
  if (opts.trigger === 'manual') {
    return { ...base, allowed: true, requiresApproval, approvalReason }
  }

  if (spendReached) {
    return {
      ...base,
      allowed: false,
      reason: `Auto-fix spend ceiling reached ($${spendUsd30d.toFixed(2)} / $${maxSpend!.toFixed(2)} per 30d).`,
    }
  }
  if (dailyReached) {
    return {
      ...base,
      allowed: false,
      reason: `Daily auto-fix dispatch quota reached (${dispatchesToday}/${maxDaily}).`,
    }
  }

  return { ...base, allowed: true, requiresApproval, approvalReason }
}

/** Fewer priced fix attempts than this in 30 days: the reserve stays at its floor. */
const FIX_RESERVE_MIN_SAMPLES = 20
/** The reserve before there is enough history, the value the fix-worker used to hard-code. */
export const FIX_RESERVE_FLOOR_USD = 0.25

/**
 * The estimated cost of one fix dispatch, compared against the owner's
 * approval threshold: the p95 of what fix attempts actually cost over the
 * last 30 days (all projects, priced rows only). One attempt is the
 * fix-worker spend on one report; a retried report counts once with its
 * retries summed, which errs high. Until there are FIX_RESERVE_MIN_SAMPLES
 * attempts the floor applies. Pure.
 */
export function fixReserveFromRows(
  rows: Array<{ report_id: string | null; cost_usd: unknown }>,
): { usd: number; samples: number; source: 'p95' | 'floor' } {
  const perAttempt = new Map<string, number>()
  for (const r of rows) {
    if (!r.report_id || r.cost_usd == null) continue
    const n = Number(r.cost_usd)
    if (!Number.isFinite(n)) continue
    perAttempt.set(r.report_id, (perAttempt.get(r.report_id) ?? 0) + n)
  }
  const costs = [...perAttempt.values()].sort((a, b) => a - b)
  if (costs.length < FIX_RESERVE_MIN_SAMPLES) {
    return { usd: FIX_RESERVE_FLOOR_USD, samples: costs.length, source: 'floor' }
  }
  // Nearest-rank p95.
  const idx = Math.min(costs.length - 1, Math.ceil(0.95 * costs.length) - 1)
  return { usd: Math.round(costs[idx]! * 10_000) / 10_000, samples: costs.length, source: 'p95' }
}

const RESERVE_TTL_MS = 10 * 60_000
let reserveCache: { at: number; value: ReturnType<typeof fixReserveFromRows> } | null = null

/**
 * fixReserveFromRows over the last 30 days of fix-worker calls, cached per
 * isolate for 10 minutes. A failed read falls back to the floor (the
 * estimate only decides whether a high-severity fix asks for approval).
 */
export async function fixCostReserve(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<ReturnType<typeof fixReserveFromRows>> {
  if (reserveCache && now.getTime() - reserveCache.at < RESERVE_TTL_MS) return reserveCache.value
  const { data, error } = await readRows('llm_invocations', (count) => db
    .from('llm_invocations')
    .select('report_id, cost_usd', { count })
    .eq('function_name', 'fix-worker')
    .gte('created_at', new Date(now.getTime() - 30 * 86_400_000).toISOString())
    .not('cost_usd', 'is', null))
  if (error) return { usd: FIX_RESERVE_FLOOR_USD, samples: 0, source: 'floor' }
  const value = fixReserveFromRows((data ?? []) as Array<{ report_id: string | null; cost_usd: unknown }>)
  reserveCache = { at: now.getTime(), value }
  return value
}

/** Snapshot stored on the dispatch row so the fix timeline can show it. */
export function budgetSnapshot(check: AutofixBudgetCheck): Record<string, unknown> {
  return {
    trigger: check.trigger,
    spend_usd_30d: Math.round(check.spendUsd30d * 10_000) / 10_000,
    unpriced_calls_30d: check.unpricedCalls30d,
    dispatches_today: check.dispatchesToday,
    max_spend_usd: check.maxSpendUsd,
    max_dispatches_per_day: check.maxDispatchesPerDay,
    cap_exceeded: check.capExceeded,
    checked_at: new Date().toISOString(),
  }
}

/** Suggested caps (owner-approved 2026-10-02); also the column defaults for new projects. */
export const DEFAULT_AUTOFIX_MAX_SPEND_USD = 2
export const DEFAULT_AUTOFIX_MAX_DISPATCHES_PER_DAY = 3

/**
 * The project spend limits the console edits through PATCH /v1/admin/settings.
 * Each is a positive number, or null for "no limit".
 *   autofix_max_spend_usd                 fix-worker LLM spend per 30 days (automatic dispatches)
 *   autofix_max_dispatches_per_day        automatic dispatches per UTC day
 *   autofix_max_open_prs                  open Mushi fix PRs at which automatic fixes stop (_shared/autofix-brakes.ts)
 *   autofix_approval_cost_threshold_usd   estimated fix cost that needs approval (high/critical)
 *   monthly_llm_budget_usd                all LLM spend per UTC month (_shared/llm-budget.ts)
 */
export const SPEND_LIMIT_FIELDS = [
  'autofix_max_spend_usd',
  'autofix_max_dispatches_per_day',
  'autofix_max_open_prs',
  'autofix_approval_cost_threshold_usd',
  'monthly_llm_budget_usd',
] as const

export type SpendLimitField = (typeof SPEND_LIMIT_FIELDS)[number]

export function isSpendLimitField(key: string): key is SpendLimitField {
  return (SPEND_LIMIT_FIELDS as readonly string[]).includes(key)
}

/** Validate one spend-limit value: a positive number (whole for the two count caps) or null. */
export function validateSpendLimit(
  field: SpendLimitField,
  value: unknown,
): { ok: true; value: number | null } | { ok: false; message: string } {
  if (value === null) return { ok: true, value: null }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: `${field} must be a number, or null for no limit` }
  }
  if (field === 'autofix_max_dispatches_per_day' || field === 'autofix_max_open_prs') {
    if (!Number.isInteger(value) || value < 1 || value > 1_000) {
      return { ok: false, message: `${field} must be a whole number from 1 to 1000, or null for no limit` }
    }
    return { ok: true, value }
  }
  if (value <= 0 || value > 100_000) {
    return { ok: false, message: `${field} must be more than 0 and at most 100000 dollars, or null for no limit` }
  }
  return { ok: true, value: Math.round(value * 100) / 100 }
}
