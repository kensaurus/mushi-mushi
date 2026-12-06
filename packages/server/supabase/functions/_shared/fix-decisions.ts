/**
 * FILE: packages/server/supabase/functions/_shared/fix-decisions.ts
 * PURPOSE: Who decided a fix PR (ADR 0124, phase 0). Every path that sees a
 *          fix PR merge, fold or close records one row in `fix_decisions`
 *          through `record_fix_decision`, which keeps one row per attempt and
 *          lets a better-attributed writer improve a row a sweep could not
 *          attribute. Records only: nothing here changes what Mushi does.
 *
 * The decider kinds:
 *   person        a human account acted: a console user, or a GitHub user
 *   fold_agent    the fix was closed into, or shipped in, a batch PR
 *   mushi_policy  Mushi itself (its GitHub App, the merge queue, Decide for me,
 *                 a newer fix superseding an older one)
 *   external      anything else: another bot, or a sweep that could not tell
 *
 * `actor_evidence` says how the kind was known. A GitHub login is weak
 * evidence of a person: agents on the owner's machine act with the owner's own
 * token. The baseline (fix_outcome_baseline) counts a person's decision only
 * with a console session that was not automated, or a human review before it.
 */

import { log as rootLog } from './logger.ts'

const log = rootLog.child('fix-decisions')

export type DeciderKind = 'person' | 'fold_agent' | 'mushi_policy' | 'external'
export type ActorEvidence =
  | 'console_session'
  | 'console_automation'
  | 'github_login'
  | 'github_bot'
  | 'mushi_app'
  | 'fold_listing'
  | 'none'
export type FixDecisionKind = 'merged' | 'folded' | 'rejected' | 'superseded' | 'closed_by_policy'
export type DecisionSource =
  | 'webhook'
  | 'ci_sync'
  | 'console'
  | 'auto_decide'
  | 'supersede'
  | 'merge_queue'
  | 'release_scan'
  | 'reconcile'
  | 'other'

export interface Decider {
  kind: DeciderKind
  evidence: ActorEvidence
  /** The GitHub login, for GitHub decisions. */
  login?: string | null
  /** The console user, for console decisions. */
  userId?: string | null
}

/** A GitHub user as webhooks send it (`sender`, `merged_by`, a review's `user`). */
export interface GithubActor {
  login?: string | null
  type?: string | null
}

/** Mushi's own GitHub App slug, from the environment; null when unset or outside Deno. */
export function mushiAppSlug(): string | null {
  try {
    const d = (globalThis as { Deno?: { env?: { get(k: string): string | undefined } } }).Deno
    return d?.env?.get('GITHUB_APP_SLUG')?.trim() || null
  } catch {
    return null
  }
}

/** True for a GitHub bot account: a Bot type or a `[bot]` login. */
export function isGithubBot(actor: GithubActor | null | undefined): boolean {
  const login = (actor?.login ?? '').toLowerCase()
  return (actor?.type ?? '').toLowerCase() === 'bot' || login.endsWith('[bot]')
}

/** Who a GitHub actor is: Mushi's App, another bot, or a human account. */
export function deciderFromGithub(actor: GithubActor | null | undefined, appSlug: string | null): Decider {
  const login = actor?.login?.trim() || null
  if (!login) return { kind: 'external', evidence: 'none' }
  if (appSlug && login.toLowerCase() === `${appSlug.toLowerCase()}[bot]`) return { kind: 'mushi_policy', evidence: 'mushi_app', login }
  if (isGithubBot(actor)) return { kind: 'external', evidence: 'github_bot', login }
  return { kind: 'person', evidence: 'github_login', login }
}

/**
 * A console user's decision. A console driven by a browser automation tool
 * (navigator.webdriver) is an agent, not a person: it never counts as one.
 */
export function deciderFromConsole(userId: string | null | undefined, automated: boolean): Decider {
  return automated
    ? { kind: 'external', evidence: 'console_automation', userId: userId ?? null }
    : { kind: 'person', evidence: 'console_session', userId: userId ?? null }
}

export interface DecisionRecord {
  decision: FixDecisionKind
  decider: Decider
  source: DecisionSource
}

/** The merge sources `finalizeFixMerge` knows. */
export type MergeSource =
  | 'console_merge'
  | 'github_webhook'
  | 'ci_sync'
  | 'fixing_reconcile'
  | 'verified_auto_merge'
  | 'merge_queue'
  | 'release_train'

/** The decision a merge records. A fix that shipped inside another PR is a fold, whoever merged that PR. */
export function mergeDecision(meta: {
  source?: MergeSource
  actorUserId?: string | null
  shippedVia?: unknown
  decider?: Decider | null
}): DecisionRecord {
  if (meta.shippedVia) return { decision: 'folded', decider: { kind: 'fold_agent', evidence: 'fold_listing' }, source: 'release_scan' }
  const source = meta.source ?? (meta.actorUserId ? 'console_merge' : undefined)
  if (meta.decider) return { decision: 'merged', decider: meta.decider, source: mergeSourceWord(source) }
  switch (source) {
    case 'console_merge':
      return { decision: 'merged', decider: deciderFromConsole(meta.actorUserId, false), source: 'console' }
    case 'merge_queue':
    case 'verified_auto_merge':
    case 'release_train':
      // A person queued it: their decision. The queue or Decide for me on its own: Mushi's.
      return meta.actorUserId
        ? { decision: 'merged', decider: deciderFromConsole(meta.actorUserId, false), source: 'merge_queue' }
        : { decision: 'merged', decider: { kind: 'mushi_policy', evidence: 'mushi_app' }, source: 'merge_queue' }
    default:
      return { decision: 'merged', decider: { kind: 'external', evidence: 'none' }, source: mergeSourceWord(source) }
  }
}

function mergeSourceWord(source: MergeSource | undefined): DecisionSource {
  switch (source) {
    case 'console_merge':
      return 'console'
    case 'github_webhook':
      return 'webhook'
    case 'ci_sync':
      return 'ci_sync'
    case 'fixing_reconcile':
      return 'reconcile'
    case 'merge_queue':
    case 'verified_auto_merge':
    case 'release_train':
      return 'merge_queue'
    default:
      return 'other'
  }
}

/** The decision a close without a merge records. */
export function closeDecision(meta: {
  source: 'ci_sync' | 'webhook' | 'console' | 'superseded'
  foldedInto?: unknown
  decider?: Decider | null
}): DecisionRecord {
  if (meta.foldedInto) {
    // A console close is someone's choice ("Folded into #N", or a close GitHub then showed was a
    // fold): the console user decided it (an automated console stays external). fold_agent is for
    // a fold nobody chose in the console: the webhook, ci-sync or a supersede seeing it later.
    if (meta.source === 'console' && meta.decider) return { decision: 'folded', decider: meta.decider, source: 'console' }
    return { decision: 'folded', decider: { kind: 'fold_agent', evidence: 'fold_listing' }, source: meta.source === 'superseded' ? 'supersede' : meta.source }
  }
  if (meta.source === 'superseded') return { decision: 'superseded', decider: { kind: 'mushi_policy', evidence: 'mushi_app' }, source: 'supersede' }
  const decider = meta.decider ?? (meta.source === 'console' ? deciderFromConsole(null, false) : { kind: 'external' as const, evidence: 'none' as const })
  return { decision: decider.kind === 'mushi_policy' ? 'closed_by_policy' : 'rejected', decider, source: meta.source }
}

// Anything with `rpc` (the service client, or a test fake).
type RpcDb = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> }

/**
 * Write the decision. `upgradeOnly` when this path did not see the decision
 * happen (the row was already merged or closed): it may improve a row nobody
 * could attribute, never add one, so decisions from before deploy are never
 * backfilled. Never throws: a merge or close is never failed by its record.
 */
export async function recordFixDecision(
  db: unknown,
  fixAttemptId: string,
  rec: DecisionRecord,
  opts: { decidedAt?: string | null; prNumber?: number | null; upgradeOnly?: boolean } = {},
): Promise<string | null> {
  try {
    const { data, error } = await (db as RpcDb).rpc('record_fix_decision', {
      p_fix_attempt_id: fixAttemptId,
      p_decision: rec.decision,
      p_kind: rec.decider.kind,
      p_evidence: rec.decider.evidence,
      p_source: rec.source,
      p_decided_at: opts.decidedAt ?? new Date().toISOString(),
      p_login: rec.decider.login ?? null,
      p_user: rec.decider.userId ?? null,
      p_pr_number: opts.prNumber ?? null,
      p_upgrade_only: opts.upgradeOnly === true,
    })
    if (error) {
      log.warn('fix decision not recorded', { fixAttemptId, decision: rec.decision, err: String(error.message ?? '').slice(0, 200) })
      return null
    }
    return typeof data === 'string' ? data : null
  } catch (err) {
    log.warn('fix decision not recorded', { fixAttemptId, decision: rec.decision, err: String(err).slice(0, 200) })
    return null
  }
}
