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
 * token. A console session is no evidence either (R4-2, 2026-12-10): an agent
 * driving the owner's signed-in browser made four "Person" rejections on
 * 2026-12-09. A console decision is a person's only with a fresh passkey or
 * authenticator proof ('person_verified', person-proof.ts); without one it is
 * recorded as 'console_unverified' and never counts as a person. The baseline
 * (fix_outcome_baseline) counts a person's decision only with 'person_verified'
 * or a human review before it.
 */

import { log as rootLog } from './logger.ts'

const log = rootLog.child('fix-decisions')

export type DeciderKind = 'person' | 'agent' | 'fold_agent' | 'mushi_policy' | 'external'
export type ActorEvidence =
  /** A console decision with a fresh passkey or authenticator proof (R4-2): the only console evidence of a person. */
  | 'person_verified'
  /** Written by an AI agent's own account (MUSHI_AGENT_USER_IDS): kind 'agent', never a person, proof or not. */
  | 'agent_account'
  /** Written before R4-2 (migration 20261216180000); read as unverified. */
  | 'console_session'
  | 'console_automation'
  /** A console decision without proof, or whose automation signals conflict (release 9): never counted as a person's. */
  | 'console_unverified'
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
  /** The person_proofs row, for 'person_verified'. */
  proofId?: string | null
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The AI agents' own console accounts (owner's decision, 2026-12-10): the secret
 * MUSHI_AGENT_USER_IDS, comma-separated auth.users ids, like MUSHI_OPERATOR_USER_IDS. An agent
 * signs in with its own account instead of driving the owner's browser; every decision it writes is
 * decided_by_kind 'agent', actor_evidence 'agent_account', even with a passkey or authenticator
 * proof (an agent can compute authenticator codes). Read lazily; unset or unreadable: no agents.
 */
export function agentUserIds(): Set<string> {
  let raw = ''
  try {
    const g = globalThis as { Deno?: { env?: { get(k: string): string | undefined } }; process?: { env?: Record<string, string | undefined> } }
    raw = g.Deno?.env?.get('MUSHI_AGENT_USER_IDS') ?? g.process?.env?.MUSHI_AGENT_USER_IDS ?? ''
  } catch {
    raw = ''
  }
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID_RE.test(s)))
}

/** True when this console user is an AI agent's account (MUSHI_AGENT_USER_IDS). */
export function isAgentAccount(userId: string | null | undefined): boolean {
  return !!userId && agentUserIds().has(userId.toLowerCase())
}

/** An agent account's decision: never a person's. */
function agentDecider(userId: string): Decider {
  return { kind: 'agent', evidence: 'agent_account', userId }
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
 * A console user's decision with nothing but the session (R4-2): a console driven by a browser
 * automation tool is an agent; any other is unverified. Neither counts as a person: only a proof does
 * (deciderFromConsoleSignals with a proof id).
 */
export function deciderFromConsole(userId: string | null | undefined, automated: boolean): Decider {
  if (userId && isAgentAccount(userId)) return agentDecider(userId)
  return automated
    ? { kind: 'external', evidence: 'console_automation', userId: userId ?? null }
    : { kind: 'external', evidence: 'console_unverified', userId: userId ?? null }
}

/**
 * What a console request says about the browser that sent it (release 9).
 * navigator.webdriver alone was not enough: on 2026-12-06 an agent's browser
 * launched with AutomationControlled off read false, and 86 agent closes were
 * recorded as a person's.
 */
export interface ConsoleSignals {
  /** The console declared automation: `automated: true` in the body. */
  declared: boolean
  /** `automationSignals` as the console reports them; null from a console that predates them. */
  reported: { webdriver: boolean; headless: boolean } | null
  /** The request's own User-Agent header. */
  userAgent: string | null
}

/** User agents only automation sends: headless Chrome, and the drivers that name themselves. */
const AUTOMATION_UA = /HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium|WebDriver/i

/** The signals of one console request, from its body and its User-Agent header. Never throws. */
export function consoleSignalsOf(body: unknown, userAgent: string | null | undefined): ConsoleSignals {
  const b = (body && typeof body === 'object' ? body : {}) as { automated?: unknown; automationSignals?: unknown }
  const s = b.automationSignals && typeof b.automationSignals === 'object' ? (b.automationSignals as { webdriver?: unknown; headless?: unknown }) : null
  return {
    declared: b.automated === true,
    reported: s ? { webdriver: s.webdriver === true, headless: s.headless === true } : null,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 400) : null,
  }
}

/**
 * What the browser says about automation (release 9, lead 2026-12-06), apart from any proof:
 *   'declared'  the console declared automation, or navigator.webdriver is on;
 *   'conflict'  a headless or driver user agent while the browser says it is not driven;
 *   null        no automation signal. That is not evidence of a person (R4-2): the 2026-12-09
 *               agent rejections showed none.
 * A refusal that is about automation (an automated console never decides a held fix) reads this,
 * never the decider's kind.
 */
export function consoleAutomationOf(s: ConsoleSignals): 'declared' | 'conflict' | null {
  if (s.declared || s.reported?.webdriver === true) return 'declared'
  const headless = s.reported?.headless === true || (s.userAgent !== null && AUTOMATION_UA.test(s.userAgent))
  return headless ? 'conflict' : null
}

/**
 * Who made a console decision, from every signal (release 9) and the person's proof (R4-2, lead
 * 2026-12-10, on the owner's delegation):
 *   - declared automation or navigator.webdriver: an agent (console_automation), proof or not;
 *   - conflicting signals: unverified (console_unverified), proof or not;
 *   - an AI agent's own account (MUSHI_AGENT_USER_IDS): an agent (agent_account), always;
 *   - a fresh passkey or authenticator proof (person-proof-db.ts claimPersonProof): a person
 *     (person_verified, with the proof id);
 *   - otherwise: unverified (console_unverified). Recorded, never counted as a person.
 */
export function deciderFromConsoleSignals(userId: string | null | undefined, s: ConsoleSignals, proofId: string | null = null): Decider {
  // An agent's own account is an agent's, whatever the browser says and whatever it proved.
  if (userId && isAgentAccount(userId)) return agentDecider(userId)
  const automation = consoleAutomationOf(s)
  if (automation === 'declared') return { kind: 'external', evidence: 'console_automation', userId: userId ?? null }
  if (automation === null && proofId) return { kind: 'person', evidence: 'person_verified', userId: userId ?? null, proofId }
  return { kind: 'external', evidence: 'console_unverified', userId: userId ?? null }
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
      ...(rec.decider.evidence === 'person_verified' ? { p_proof_id: rec.decider.proofId ?? null } : {}),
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

/**
 * "Merge anyway" (D22, lead 2026-12-10): a person merged a fix past the AI review's hold or "fix
 * first", with a reason. Marks the person's merge decision (fix_decisions.override, migration
 * 20261216150000). Only a verified person's console decision is marked (R4-2); never throws, the merge already happened.
 */
export async function markMergeOverReview(db: unknown, fixAttemptId: string, reason: string): Promise<boolean> {
  try {
    const { error } = await (db as { from: (t: string) => { update: (p: Record<string, unknown>) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => PromiseLike<{ error: { message?: string } | null }> } } } } })
      .from('fix_decisions')
      .update({ override: 'merge_over_review', override_reason: reason.trim().slice(0, 500) || null, updated_at: new Date().toISOString() })
      .eq('fix_attempt_id', fixAttemptId)
      .eq('decided_by_kind', 'person')
      .eq('actor_evidence', 'person_verified')
    if (error) {
      log.warn('merge over review not recorded', { fixAttemptId, err: String(error.message ?? '').slice(0, 200) })
      return false
    }
    return true
  } catch (err) {
    log.warn('merge over review not recorded', { fixAttemptId, err: String(err).slice(0, 200) })
    return false
  }
}
