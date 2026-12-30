/**
 * FILE: packages/server/supabase/functions/api/routes/work.ts
 * PURPOSE: Local workers (ADR 0048, console ops plan P2), served by `api-work`
 *          (deploy size limit; `api` forwards these paths).
 *
 *   The daemon (`mushi work --daemon`), with a worker:run key only:
 *     POST /v1/worker/heartbeat            register the host and its lanes, renew leases (work-heartbeat.ts,
 *                                          also served by `api` itself);
 *                                          answers each lane's closed settings and the host guards
 *     POST /v1/worker/claim                { laneId } a first-time user test the console queued for the
 *                                          lane's app first, when the daemon runs them (ADR 0053
 *                                          amendment); then by the lane's mode (P3): fix and skill take a
 *                                          report (the queue first, then ranked ones for fix);
 *                                          conflicts a merge-queue conflict (ADR 0049); audit
 *                                          one audit pass (ADR 0050)
 *                                          A Screens capture of a phone app (ADR 0079) comes right after,
 *                                          for a daemon that drives an emulator (takes screens_capture)
 *                                          An upkeep job (ADR 0161, work-upkeep.ts) comes last, for a fix
 *                                          lane with nothing else to do (takes upkeep)
 *     POST /v1/worker/claims/:id/apk       a capture claim: a fresh download address of its APK
 *     POST /v1/worker/claims/:id/renew     extend the lease
 *     POST /v1/worker/claims/:id/done      { outcome, failureKind?, fixId?, prUrl?, detail?, headAfter? }
 *     POST /v1/worker/claims/:id/findings  an audit claim files one reproduced finding (code_audit):
 *                                          201 filed, 200 merged into an open pattern or regressed,
 *                                          202 deferred over the app's open cap (ADR 0063)
 *     GET  /v1/worker/claims/:id/recheck   an audit claim reads the app's open code-audit reports and
 *                                          the deferred findings that fit (ADR 0063)
 *     POST /v1/worker/claims/:id/recheck   { sha, base, results, deferredGone } closes what no longer
 *                                          reproduces on the default branch (ADR 0063)
 *     POST /v1/worker/revoke               the key revokes itself (`mushi worker revoke`)
 *
 *   The console and the CLI:
 *     GET    /v1/admin/work/lanes          ?projectId= hosts, lanes, queues, recent runs (mcp:read)
 *     PATCH  /v1/admin/work/lanes/:id      lane settings (console session, non-viewers)
 *     PUT    /v1/admin/work/lanes/:id/queue { reportIds, append?, front? } (console session, non-viewers):
 *                                          replace the queue, or add to its end (append) or its top (front)
 *     POST   /v1/admin/work/lanes/:id/queue/move { reportId, to: top|up|down|bottom|remove } one report,
 *                                          one or two rows; answers the fresh queue
 *     POST   /v1/admin/work/lanes/:id/queue/move-all { toLaneId } every waiting report to the end of another
 *                                          lane of the same app, with where from and why (audited)
 *     PATCH  /v1/admin/work/hosts/:id      host guards (console session, the host's owner)
 *     DELETE /v1/admin/work/hosts/:id      revoke a host and its key (console session, the owner)
 *     POST   /v1/admin/work/hosts/:id/lanes { paused } pause or resume every lane of one machine
 *                                          (console session, non-viewers of each lane's app; audited)
 *     POST   /v1/admin/work/hosts/:id/unsandboxed { allow, reason } code work without a sandbox on a
 *                                          "sandbox": "off" machine (its owner, owner/admin of each of its
 *                                          apps; audited; release 8)
 *     POST   /v1/admin/work/key            { projectIds, label?, expiresInDays? } mint a worker:run key (mcp:write)
 *     GET    /v1/admin/work/code-audit/backlog, POST …/code-audit/collapse: work-collapse.ts
 *            (`mushi work --collapse-backlog`, ADR 0065)
 *     GET    /v1/admin/work/stats, POST …/claims/:id/stop, POST …/hosts/:id/recheck: work-status.ts
 *            (worker flags, ADR 0048 amendment 2026-10-28; the lanes answer carries `flags` too)
 *
 * Control is pull-only: the server never reaches the machine, and its answer
 * holds values from a closed set (_shared/work-lanes.ts), never a command or
 * a path. The lease (_shared/work-claims.ts) is what every other dispatcher
 * reads, so a report a lane holds gets no cloud agent at the same time.
 */

import { cleanText } from '../../_shared/clean-text.ts'
import { asRead } from '../../_shared/request-write-scope.ts'
import { askIdOf, claimAsk, settleAskClaim, type ReadPull } from '../../_shared/work-asks.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { keyProjectLimit } from '../../_shared/key-project-scope.ts'
import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { hashApiKey } from '../../_shared/api-key-mint.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { numberedNotices } from '../../_shared/ai-addressed-text.ts'
import { composeFixPacket, fixPacketContextFromReport, fixPacketNotice } from '../../_shared/fix-packet.ts'
import { reportForModel, textForModel } from '../../_shared/report-for-model.ts'
import { composeTogetherPacket, FIX_TOGETHER_TAKE, TOGETHER_MAX_PER_PR, togetherSkip } from '../../_shared/fix-together.ts'
import { CONTINUE_PR_TAKE, PERSON_ANSWER_TAKE, personAnswerForDaemon, personAnswerOf } from '../../_shared/person-answer.ts'
import { nativePlaybookForReport, playbookSource } from '../../_shared/native-playbook.ts'
import { activeWorkClaims, claimYieldsToCloudFix, enqueueReports, queuedForLocalLanes, QUEUE_MODES, queuePosition, WORK_LEASE_MS, type QueueLane } from '../../_shared/work-claims.ts'
import { AUDIT_FINDINGS_PER_HOUR, auditRecheckDue, outcomeKindRefusal, parseAuditFinding } from '../../_shared/work-modes.ts'
import { registerCodeAuditCollapseRoutes } from './work-collapse.ts'
import { applyRecheck, auditFiledLastHour, codeAuditBacklog, fileAuditFinding, parseRecheckBody, recheckList } from './work-audit.ts'
import { claimFreshEyes, endFreshEyesRun, webCaptureAccount, type FreshEyesClaimDeps } from './work-fresh-eyes.ts'
import { captureApkUrl, claimCapture, defaultCaptureClaimDeps, type CaptureClaimDeps } from './work-capture.ts'
import { endCaptureRun } from '../../_shared/screens-capture-io.ts'
import { CAPTURE_TAKE, CAPTURE_WEB_TAKE } from '../../_shared/screens-capture-queue.ts'
import { mintSyntheticAccount } from '../../_shared/synthetic-accounts.ts'
import { hookAccountFor } from '../../_shared/test-account-hook-io.ts'
import { isOperatorUser } from '../../_shared/operator-gate.ts'
import { postTeamNote } from '../../_shared/reporter-comms.ts'
import { claimConflict, endConflictClaim, type ModeLane } from '../../_shared/work-conflicts.ts'
import {
  claimFirstFree,
  hasLiveAttempt,
  hostGuardsFrom,
  hostOnline,
  inLocalCooldown,
  laneInfraBackoff,
  recentlySkipped,
  infraLoopingReports,
  REPORT_INFRA_WINDOW_MS,
  laneClaimBlock,
  laneConfigFromRow,
  mayAutoRequeue,
  meetsSeverityFloor,
  MIN_SEVERITIES,
  onePerGroup,
  parseClaimDone,
  missingColumn,
  ranModelLabel,
  selectWithFallback,
  accountRoutingFrom,
  parseHostGuards,
  parseLaneSettings,
  rankWorkCandidates,
  type AttemptLite,
  type LaneConfig,
  type MinSeverity,
  CAPTURES_ONLY_QUEUE_REFUSAL,
  codeWorkRefusal,
  hostMayRunCode,
  hostRunsUnsandboxed,
  isSecurityWork,
  unsandboxedRefusal,
  laneTakesCodeWork,
  mayQueueOnAppLanes,
  sandboxRequiredRefusal,
  takesCapturesOnly,
  takesQueueOnly,
} from '../../_shared/work-lanes.ts'
import { callerCanAccessProject, callerCanAccessProjects, callerReachableProjectIds } from '../shared.ts'
import { readKeyEnds } from '../../_shared/worker-key-end.ts'
import { claimUpkeep, upkeepEnding } from './work-upkeep.ts'
import { flagClaim, flagHost, flagsFor } from './work-flag-reads.ts'
import { registerWorkStatusRoutes } from './work-status.ts'
import { cursorLoginView, parseStoredCursorLogin } from '../../_shared/cursor-login.ts'
import { plaintextHolder } from '../../_shared/key-holder.ts'
import { err, HOST_COLUMNS, LANE_COLUMNS, laneAgentOf, readLanesWithAgent, registerWorkerHeartbeatRoute, workerOnly, type HostRow, type LaneRow } from './work-heartbeat.ts'
import { maskEmail } from '../../_shared/work-telemetry.ts'
import { signalDispatchBlock } from '../../_shared/report-signal.ts'
import { selfPickBlock } from '../../_shared/autofix-brakes.ts'
import { repeatedAgentVerdict } from '../../_shared/repeated-verdict.ts'
import { waitingOnOwner } from '../../_shared/waiting-on-owner.ts'
import { askCapForLane } from '../../_shared/ask-cap-db.ts'
import { attentionForLane } from '../../_shared/attention-gate.ts'
import { REPORT_TIER_COLUMNS, reportTier, type ReportText } from '../../_shared/report-risk.ts'
import { loadFixOutcomeStrata } from '../../_shared/fix-outcome-strata-db.ts'
import type { FixOutcomeStrata } from '../../_shared/fix-outcome-strata.ts'
import { contentClaimOf } from '../../_shared/content-claim.ts'
import { safetyCheck, type SafetyVerdict } from '../../_shared/safety-stops.ts'
import { NO_AGENT_UNREADABLE, noAgentReason } from '../../_shared/ai-scan/no-agent.ts'
import { driftConfirmBlocks } from '../../_shared/security-check/drift-confirm.ts'
import { UPKEEP_NO_CHANGES } from '../../_shared/upkeep-link.ts'
import { upkeepReports } from '../../_shared/upkeep-link-db.ts'
import { activeAutoPause, automaticFixRefusal } from '../../_shared/report-auto-budget.ts'
import { storeAutoPause } from '../../_shared/report-auto-budget-db.ts'
import { retryAfter } from '../../_shared/retry-after.ts'

const wlog = log.child('work-routes')

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IN_CHUNK = 100
/** Reports a claim considers per pass: the lane's queue head, then this many ranked candidates per status. */
const QUEUE_HEAD = 20
const CANDIDATES_PER_STATUS = 50
/**
 * Waiting (open) reports in a queue at once, per lane. A fixed, verified or
 * dismissed report leaves the queue on every queue write, so it never counts.
 * 200 holds the largest real queue (glot.it, 159 open on 2026-11-16) with room;
 * the claim only reads the head (QUEUE_HEAD), so a long queue costs nothing.
 */
export const QUEUE_MAX = 200
/** Report ids one queue request may carry (a bulk "Send to my local worker" sends at most this many). */
export const QUEUE_REQUEST_MAX = 50
const QUEUE_MOVES = ['top', 'up', 'down', 'bottom', 'remove'] as const
type QueueMove = (typeof QUEUE_MOVES)[number]
const CLOSED_STATUSES = new Set(['fixed', 'verified', 'dismissed'])
/** Claim outcomes that answered a report: another lane's queue row from before the answer is spent. */
const ANSWERED_OUTCOMES: ReadonlySet<string> = new Set(['pr_opened', 'pushed', 'no_change', 'verdict', 'gone'])
export const WORKER_KEY_SCOPES = ['worker:run'] as const
export const WORKER_KEY_MINTS_PER_HOUR = 10
/** How long a worker key may live, in days; left out, the key lasts until it is revoked. */
export const WORKER_KEY_EXPIRY_DAYS = [1, 7, 30, 90] as const
const CLAIMS_PER_MINUTE = 30
const RECENT_DAYS = 7

type Role = 'owner' | 'admin' | 'member' | 'viewer' | null

export interface WorkRouteDeps {
  getServiceClient: () => Db
  /** Ask for changes: the pull request a lane is about to continue (work-asks.ts). */
  readPull?: ReadPull
  /** A worker:run key (JWTs fall through and are refused in workerOnly). */
  workerAuth: MiddlewareHandler
  adminOrApiKeyRead: MiddlewareHandler
  adminOrApiKeyWrite: MiddlewareHandler
  jwtAuth: MiddlewareHandler
  access: (c: Ctx, db: Db, userId: string, projectId: string) => Promise<{ allowed: boolean; role: Role }>
  /** The heartbeat's check of every app it names, in one read (work-heartbeat.ts). */
  accessMany: (c: Ctx, db: Db, userId: string, projectIds: string[]) => Promise<Map<string, { allowed: boolean; role: Role }>>
  projectIds: (c: Ctx, db: Db, userId: string) => Promise<string[]>
  claimRateLimit: (db: Db, key: string, limit: number, windowSec: number) => Promise<{ allowed: boolean; retryAfterSec?: number }>
  logAudit: typeof logAudit
  /** Files a reproduced audit finding (work-modes.ts); injectable for tests. */
  fileFinding: typeof fileAuditFinding
  /** First-time user tests (ADR 0053 amendment): who may mint test accounts, read at call time. */
  freshEyes: () => FreshEyesClaimDeps
  /** Screens captures (ADR 0079): where the APK's download address comes from. */
  capture?: CaptureClaimDeps
  /**
   * ADR 0082: whether an agent's "already fixed" (a `gone` claim that names a
   * fix attempt) is proven: agent-verdict.ts `findAlreadyFixedProof`.
   * Injectable for tests.
   */
  alreadyFixedProof?: (db: Db, target: { attemptId: string; reportId: string; projectId: string; agent: string }, reason: string) => Promise<{ proof: unknown | null; missing: string }>
  /** Safety stops and kill switches for a lane's claim (ADR 0092); injectable for tests. */
  safety?: (db: Db, projectId: string, laneId: string) => Promise<SafetyVerdict>
  now: () => Date
}

export const defaultWorkRouteDeps: WorkRouteDeps = {
  getServiceClient,
  workerAuth: adminOrApiKey({ scope: 'worker:run' }) as MiddlewareHandler,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  adminOrApiKeyWrite: adminOrApiKey({ scope: 'mcp:write' }) as MiddlewareHandler,
  jwtAuth: jwtAuth as MiddlewareHandler,
  access: (c, db, userId, projectId) => callerCanAccessProject(c, db, userId, projectId),
  accessMany: (c, db, userId, projectIds) => callerCanAccessProjects(c, db, userId, projectIds),
  // A person's machines work for apps of all their teams, and "pause all" on one reaches every lane of it.
  projectIds: (c, db, userId) => callerReachableProjectIds(c, db, userId),
  claimRateLimit: (db, key, limit, windowSec) => claimTenantRateLimit(db, key, limit, windowSec),
  logAudit,
  fileFinding: fileAuditFinding,
  freshEyes: () => ({
    mint: (db, createdBy, now) => mintSyntheticAccount(db, createdBy, now, Deno.env.get('MUSHI_FRESH_EYES_EMAIL_DOMAIN')),
    isOperator: isOperatorUser,
    hookAccount: hookAccountFor,
  }),
  safety: (db, projectId, laneId) => safetyCheck(db as never, projectId, 'lane', { laneId, log: wlog }),
  now: () => new Date(),
}

/** A helper's refusal: the answer to send instead of the row it looked for. */
class Refusal {
  constructor(readonly response: Response) {}
}

function chunks<T>(xs: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK))
  return out
}

interface ClaimRow {
  id: string
  lane_id: string
  host_id: string
  project_id: string
  /** Null for conflict, audit, fresh_eyes, capture and upkeep claims. */
  report_id: string | null
  kind: 'fix' | 'conflict' | 'audit' | 'fresh_eyes' | 'capture' | 'upkeep'
  merge_queue_id: string | null
  /** A first-time user test the console queued (fresh_eyes claims), or a Screens capture (capture claims). */
  ux_run_id: string | null
  head_after: string | null
  status: string
  from_queue: boolean
  claimed_at: string
  lease_until: string
  finished_at: string | null
  outcome: string | null
  failure_kind: string | null
  auto_requeued: boolean
  fix_attempt_id: string | null
  pr_url: string | null
  detail: string | null
  /** A combined fix's child claim (ADR 0111): the lead claim it runs under. */
  combined_into?: string | null
}

const CLAIM_COLUMNS = 'id, lane_id, host_id, project_id, report_id, kind, merge_queue_id, ux_run_id, head_after, status, from_queue, claimed_at, lease_until, finished_at, outcome, failure_kind, auto_requeued, fix_attempt_id, pr_url, detail, combined_into'
// The last four are for the warnings about the report's own text (AGENT_NOTICE_COLUMNS); they are not sent to the
// worker. One literal: a joined string loses the types of the select.
const REPORT_DETAIL_COLUMNS =
  'id, project_id, summary, description, source, category, severity, status, component, confidence, stage2_analysis, reproduction_steps, repro_timeline, bug_ontology_tags, created_at, environment, breadcrumbs, console_logs, network_logs'
const ATTEMPT_COLUMNS = 'id, report_id, status, agent, pr_url, pr_state, merged_at, error, created_at, failure_category'

/** The worker's own lane: the lane's host sends this key and is not revoked. */
async function ownLane(db: Db, c: Ctx, laneId: string): Promise<{ lane: LaneRow; host: HostRow } | Refusal> {
  if (!UUID_RE.test(laneId)) return new Refusal(err(c, 'VALIDATION_ERROR', 'laneId must be a lane id.', 400))
  const { data: lane, error } = await readLanesWithAgent((cols) => db.from('work_lanes').select(cols).eq('id', laneId).maybeSingle())
  if (error) return new Refusal(err(c, 'DB_ERROR', 'Could not read the lane.', 500))
  if (!lane) return new Refusal(err(c, 'NOT_FOUND', 'No such lane. Send a heartbeat to register it first.', 404))
  const { data: host, error: hostErr } = await db
    .from('work_hosts')
    .select(HOST_COLUMNS)
    .eq('id', (lane as LaneRow).host_id)
    .eq('api_key_id', c.get('apiKeyId') as string)
    .maybeSingle()
  if (hostErr) return new Refusal(err(c, 'DB_ERROR', 'Could not read the host.', 500))
  if (!host) return new Refusal(err(c, 'NOT_FOUND', 'That lane belongs to another worker.', 404))
  if ((host as HostRow).revoked_at) return new Refusal(err(c, 'HOST_REVOKED', 'This worker was revoked in the console. Stop, and set it up again with `mushi worker install`.', 403))
  return { lane: lane as LaneRow, host: host as HostRow }
}

/** The ask for changes a fix claim works on (MB-007), or null. Read on its own: the column is newer than the table. */
async function claimAskId(db: Db, claim: Pick<ClaimRow, 'id' | 'kind'>): Promise<string | null> {
  if (claim.kind !== 'fix') return null
  const { data } = await db.from('work_claims').select('person_answer').eq('id', claim.id).maybeSingle()
  return askIdOf((data as { person_answer?: unknown } | null)?.person_answer)
}

/** The worker's own claim, by id. */
async function ownClaim(db: Db, c: Ctx, claimId: string): Promise<ClaimRow | Refusal> {
  if (!UUID_RE.test(claimId)) return new Refusal(err(c, 'VALIDATION_ERROR', 'claim id must be a uuid.', 400))
  const { data: claim, error } = await db.from('work_claims').select(CLAIM_COLUMNS).eq('id', claimId).maybeSingle()
  if (error) return new Refusal(err(c, 'DB_ERROR', 'Could not read the claim.', 500))
  if (!claim) return new Refusal(err(c, 'NOT_FOUND', 'No such claim.', 404))
  const { data: host, error: hostErr } = await db
    .from('work_hosts')
    .select('id, revoked_at')
    .eq('id', (claim as ClaimRow).host_id)
    .eq('api_key_id', c.get('apiKeyId') as string)
    .maybeSingle()
  if (hostErr) return new Refusal(err(c, 'DB_ERROR', 'Could not read the host.', 500))
  if (!host) return new Refusal(err(c, 'NOT_FOUND', 'That claim belongs to another worker.', 404))
  if ((host as { revoked_at: string | null }).revoked_at) return new Refusal(err(c, 'HOST_REVOKED', 'This worker was revoked in the console.', 403))
  return claim as ClaimRow
}

/**
 * Put an infra-failed (or lease-expired) report back at the front of its lane,
 * at most once a week per report on its own (ADR 0048): after that a person
 * decides, with /pipeline's "Requeue".
 */
async function autoRequeue(db: Db, claim: ClaimRow, failureKind: string | null, source: 'requeue' | 'lease_expired', now: Date, opts: { always?: boolean } = {}): Promise<boolean> {
  // Conflict and audit claims hold no report: there is nothing to put back.
  if (!claim.report_id) return false
  if (!opts.always) {
    const since = new Date(now.getTime() - 7 * 86_400_000).toISOString()
    const { data: earlier, error } = await db
      .from('work_claims')
      .select('claimed_at')
      .eq('report_id', claim.report_id)
      .eq('auto_requeued', true)
      .gte('claimed_at', since)
    if (error) {
      wlog.warn('auto requeue skipped: earlier requeues unreadable', { claimId: claim.id, err: error.message })
      return false
    }
    if (!mayAutoRequeue({ failureKind: failureKind as 'infra' | 'code' | null }, (earlier ?? []) as Array<{ claimed_at: string }>, now)) return false
  }
  // A combined fix (ADR 0111) goes back whole, under its lead: never a child alone.
  if (claim.combined_into) return false
  const { data: kids } = claim.kind === 'fix' ? await db.from('work_claims').select('report_id').eq('combined_into', claim.id) : { data: [] }
  const combined = ((kids ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id).filter((r): r is string => !!r)
  // Ask for changes goes back with the person's text. Read on its own: before migration 20261205951700 the column is missing (42703).
  const { data: asked } = claim.kind === 'fix' ? await db.from('work_claims').select('person_answer').eq('id', claim.id).maybeSingle() : { data: null }
  const personAnswer = (asked as { person_answer?: Record<string, unknown> | null } | null)?.person_answer ?? null
  const lane: QueueLane = { id: claim.lane_id, projectId: claim.project_id, hostId: claim.host_id }
  const q = await enqueueReports(db, lane, [claim.report_id!], { source, front: true, now, ...(combined.length ? { combined } : {}), ...(personAnswer ? { personAnswer } : {}) })
  if ('error' in q) {
    wlog.warn('auto requeue failed', { claimId: claim.id, err: q.error })
    return false
  }
  // The once-a-week mark is for the report's own failures, not a spent account's.
  if (!opts.always) await db.from('work_claims').update({ auto_requeued: true, updated_at: now.toISOString() }).eq('id', claim.id)
  return true
}

/**
 * End leases that ran out in this app: expired, counted as infra. A report is
 * put back once; a conflict's queue row is freed and its cap slot given back; an
 * upkeep job may be taken over.
 */
export async function expireLeases(db: Db, projectId: string, now: Date): Promise<number> {
  const { data, error } = await db
    .from('work_claims')
    .select(CLAIM_COLUMNS)
    .eq('project_id', projectId)
    .eq('status', 'active')
    .lt('lease_until', now.toISOString())
    .limit(50)
  if (error) {
    wlog.warn('lease expiry read failed', { projectId, err: error.message })
    return 0
  }
  let n = 0
  for (const claim of (data ?? []) as ClaimRow[]) {
    const endUpkeep = await upkeepEnding(db, claim)
    const { data: ended } = await db
      .from('work_claims')
      .update({ status: 'expired', outcome: 'lease_expired', failure_kind: 'infra', finished_at: now.toISOString(), updated_at: now.toISOString(), detail: 'The worker stopped renewing its lease (it was stopped, lost its network or crashed).' })
      .eq('id', claim.id)
      .eq('status', 'active')
      .select('id')
    if (!ended || (ended as unknown[]).length === 0) continue
    n++
    if (claim.kind === 'conflict') {
      const { data: lane } = await db.from('work_lanes').select('name').eq('id', claim.lane_id).maybeSingle()
      await endConflictClaim(db, claim, { outcome: 'lease_expired', failureKind: 'infra', detail: 'its lease ran out', headAfter: null }, (lane as { name?: string } | null)?.name ?? 'a lane', now)
    } else if (claim.kind === 'fresh_eyes') {
      await endFreshEyesRun(db, claim.ux_run_id, 'lease_expired', null, now)
    } else if (claim.kind === 'capture') {
      await endCaptureRun(db, claim.ux_run_id, 'lease_expired', null, now)
    } else if (claim.kind === 'upkeep') {
      await endUpkeep('gone', now)
    } else {
      const askId = await claimAskId(db, claim)
      if (askId) await settleAskClaim(db as never, askId, { headAfter: null, detail: 'the worker stopped answering.' }, now)
      else await autoRequeue(db, claim, 'infra', 'lease_expired', now)
    }
  }
  return n
}

interface CandidateReport {
  id: string
  project_id: string
  severity: string | null
  status: string
  source: string | null
  category?: string | null
  /** 'security' or 'data_loss' (ADR 0143, migration 20261218210000). */
  risk_kind?: string | null
  created_at: string
  report_group_id: string | null
  /** 'signal': a machine guess no person promoted (ADR 0075 §7). */
  lane?: string | null
  description?: string | null
  signal_promoted_at?: string | null
  /** Read for selfPickBlock: the report's kind (ADR 0134), and whether it is content, not code. */
  summary?: string | null
  title?: string | null
  confidence?: number | null
  proactive_trigger?: string | null
  custom_metadata?: Record<string, unknown> | null
  /** The per-report budget counts from the last reopen (report-auto-budget.ts). */
  reopened_at?: string | null
  stage2_confidence?: unknown
  stage2_content_claim?: string | null
  env_platform?: string | null
  stage1_model?: string | null
  stage2_model?: string | null
  /** A queued combined fix (ADR 0111): the other reports fixed with this one, in one PR. */
  combined?: string[]
  /** Ask for changes (person-answer.ts): what a person wrote for this fix, from the queue row. */
  personAnswer?: Record<string, unknown>
}

const CANDIDATE_COLUMNS =
  'id, project_id, severity, status, source, category, risk_kind, created_at, report_group_id, lane, description, signal_promoted_at, summary, title, confidence, proactive_trigger, custom_metadata, reopened_at, stage1_model, stage2_model, stage2_confidence:stage2_analysis->confidence, stage2_content_claim:stage2_analysis->>contentClaim, env_platform:environment->>platform'

/**
 * A lane picks an open report on its own only when fixes for its kind of report
 * usually ship (ADR 0134) and the report is about code, not content
 * (autofix-brakes.ts selfPickBlock). A person who promoted it, or queued it,
 * already decided.
 * @internal Exported for tests.
 */
export function laneMayPick(r: CandidateReport, opts: { strata?: FixOutcomeStrata | null } = {}): boolean {
  if (r.signal_promoted_at) return true
  return selfPickBlock(candidateDiagnosis(r), opts) == null
}

/**
 * C2: the ids among `ids` a machine without the sandbox may not take: security
 * reports (isSecurityWork) and reports whose fix tier is high or unknown
 * (report-risk.ts reportTier: a report naming no file is unknown, and unknown
 * counts as high). Read in one query: a queued combined fix and a pull request
 * to continue name reports the candidate rows do not carry.
 */
async function unsandboxedHeldIds(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Set()
  const { data, error } = await db.from('reports').select(`${REPORT_TIER_COLUMNS}, category, risk_kind, custom_metadata`).in('id', unique)
  if (error) throw new Error(`reports read failed: ${error.message}`)
  const rows = (data ?? []) as unknown as Array<ReportText & { id: string; category: string | null; risk_kind: string | null; custom_metadata: unknown }>
  return new Set(rows.filter((r) => isSecurityWork(r) || reportTier(r) !== 'low').map((r) => r.id))
}

/** A candidate as the floor and the ask cap read it (ask-cap-db.ts). */
function laneAskRow(r: CandidateReport) {
  return { id: r.id, source: r.source, proactive_trigger: r.proactive_trigger ?? null, custom_metadata: r.custom_metadata ?? null, platform: r.env_platform ?? null }
}

function candidateDiagnosis(r: CandidateReport) {
  return {
    source: r.source,
    platform: r.env_platform ?? null,
    proactive_trigger: r.proactive_trigger ?? null,
    confidence: r.confidence ?? null,
    custom_metadata: r.custom_metadata ?? null,
    stage2_analysis: { confidence: r.stage2_confidence, contentClaim: r.stage2_content_claim },
    summary: r.summary ?? null,
    title: r.title ?? null,
    description: r.description ?? null,
    stage1_model: r.stage1_model ?? null,
    stage2_model: r.stage2_model ?? null,
  }
}

/**
 * The reports a lane may claim now, in order: its queue (a person's order;
 * the 7-day cooldown does not apply, as `mushi work --report` never did), then
 * classified and reopened reports ranked worst first, newest first. Never a
 * report with an active claim, an in-flight cloud dispatch, a live run or an
 * open PR; a ranked one also never in a local cooldown, nor one waiting in
 * another lane's queue. A `skill` lane takes only skill-run rounds from its
 * own queue (ADR 0042 amendment), never ranked bug reports. Ranked reports
 * also stop at the lane's drain floor (min_severity), and a duplicate group is
 * fixed once: never while another member is being fixed, and one member at a
 * time (onePerGroup).
 */
export async function claimCandidates(db: Db, lane: LaneRow, now: Date, opts: { together?: boolean; answers?: boolean; /** Filled with the queue's asks for changes (MB-007). */ asks?: Array<{ askId: string; reportId: string }> } = {}): Promise<Array<CandidateReport & { fromQueue: boolean }>> {
  const skillOnly = lane.mode === 'skill'
  // "Queue only" (Takes): no ranked report at all, decided before the floor
  // below, where an unknown value would read as "every severity".
  const queueOnly = takesQueueOnly(lane.min_severity)
  const readQueue = (columns: string) =>
    db
      .from('work_queue')
      .select(columns)
      .eq('lane_id', lane.id)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(QUEUE_HEAD)
  type QueueRow = { report_id: string; position: number; created_at: string; combined_report_ids?: string[] | null; source?: string | null; person_answer?: Record<string, unknown> | null }
  let read = await readQueue('report_id, position, created_at, combined_report_ids, source, person_answer')
  // Before migration 20261205951700: no person answers yet; before 20261204700000: no combined fixes.
  if (read.error?.code === '42703') read = await readQueue('report_id, position, created_at, combined_report_ids, source')
  if (read.error?.code === '42703') read = await readQueue('report_id, position, created_at')
  // Queued by a person in the console: their decision. Filed and queued by a key
  // (an agent or a script), or put back after a failed run: not a person's.
  const queuedByPerson = new Set(((read.data ?? []) as unknown as QueueRow[]).filter((r) => r.source === 'console').map((r) => r.report_id))
  if (read.error) throw new Error(`work queue read failed: ${read.error.message}`)
  const queueRows = (read.data ?? []) as unknown as QueueRow[]
  // A combined fix (ADR 0111) waits in the queue for a daemon that takes it.
  const combinedOf = new Map(
    ((queueRows ?? []) as Array<{ report_id: string; combined_report_ids?: string[] | null }>)
      .filter((r) => Array.isArray(r.combined_report_ids) && r.combined_report_ids.length > 0)
      .map((r) => [r.report_id, r.combined_report_ids as string[]]),
  )
  // Ask for changes waits for a daemon that puts the person's text in the prompt: an older one would drop it.
  const answerOf = new Map(
    queueRows
      .filter((r) => r.person_answer && typeof r.person_answer === 'object')
      .map((r) => [r.report_id, r.person_answer as Record<string, unknown>]),
  )
  const queued = ((queueRows ?? []) as Array<{ report_id: string }>)
    .map((r) => r.report_id)
    .filter((id) => opts.together || !combinedOf.has(id))
    .filter((id) => opts.answers || !answerOf.has(id))
    // An ask that continues a pull request (MB-007) is claimed on its own (claimAsk), never as a plain fix.
    .filter((id) => !askIdOf(answerOf.get(id)))
  for (const [reportId, a] of answerOf) {
    const askId = askIdOf(a)
    if (askId) opts.asks?.push({ askId, reportId })
  }

  // ADR 0134: a lane picks on its own only a kind of report whose fixes provably ship more often than not.
  const strata = skillOnly || queueOnly ? null : await loadFixOutcomeStrata(db)
  const lists = await Promise.all(
    (skillOnly || queueOnly ? [] : ['classified', 'reopened']).map((status) =>
      db
        .from('reports')
        .select(CANDIDATE_COLUMNS)
        .eq('project_id', lane.project_id)
        .eq('status', status)
        // A machine guess is never sent to a coding agent until a person
        // promotes it (ADR 0075 §7). Before 2026-12-01 a fix lane took
        // classified code-audit guesses like any bug.
        .neq('lane', 'signal')
        .order('created_at', { ascending: false })
        .limit(CANDIDATES_PER_STATUS),
    ),
  )
  for (const l of lists) if (l.error) throw new Error(`reports read failed: ${l.error.message}`)
  const floor = (MIN_SEVERITIES as readonly string[]).includes(lane.min_severity ?? '') ? (lane.min_severity as MinSeverity) : null
  const ranked = rankWorkCandidates(lists.flatMap((l) => (l.data ?? []) as CandidateReport[]))
    .filter((r) => meetsSeverityFloor(r.severity, floor))
    .filter((r) => signalDispatchBlock(r) == null)
    .filter((r) => laneMayPick(r, { strata }))

  let queuedReports: CandidateReport[] = []
  if (queued.length) {
    const { data, error } = await db.from('reports').select(CANDIDATE_COLUMNS).in('id', queued)
    if (error) throw new Error(`queued reports read failed: ${error.message}`)
    const byId = new Map(((data ?? []) as CandidateReport[]).map((r) => [r.id, r]))
    const stale: string[] = []
    for (const id of queued) {
      const r = byId.get(id)
      // A guess no person promoted leaves the queue too: no claim may take it, and it
      // would hold a place under QUEUE_MAX. Promoted, it can be queued again.
      if (!r || r.project_id !== lane.project_id || CLOSED_STATUSES.has(r.status) || signalDispatchBlock(r) != null) stale.push(id)
      // Content, not code (a price, a translation…): only a person in the console may send it to an agent.
      // It stays queued, so the console shows it waiting; a person re-queues it from there to run it.
      else if (!queuedByPerson.has(id) && contentClaimOf(candidateDiagnosis(r))) continue
      // A skill lane leaves a bug report someone queued in it where it is.
      else if (!skillOnly || r.source === 'skill_run') {
        queuedReports.push({ ...r, ...(combinedOf.has(id) ? { combined: combinedOf.get(id) } : {}), ...(answerOf.has(id) ? { personAnswer: answerOf.get(id) } : {}) })
      }
    }
    // A queued report another lane already answered after it was queued here
    // (a PR, a verdict such as "already fixed", no change) leaves the queue:
    // report 049cd260 ran on a second lane 7 minutes after the first lane's
    // verdict (2026-12-04). Two lanes never hold one report at once
    // (uq_work_claims_active_report); this stops the second run in a row.
    // Re-queue it after the answer to run it again on purpose.
    if (queuedReports.length) {
      const queuedAt = new Map(((queueRows ?? []) as Array<{ report_id: string; created_at: string }>).map((r) => [r.report_id, Date.parse(r.created_at)]))
      const { data: answered, error: ansErr } = await db
        .from('work_claims')
        .select('report_id, lane_id, outcome, finished_at')
        .in('report_id', queuedReports.map((r) => r.id))
        .neq('lane_id', lane.id)
        .in('outcome', [...ANSWERED_OUTCOMES])
      if (ansErr) throw new Error(`answered claims read failed: ${ansErr.message}`)
      const done = new Set(
        ((answered ?? []) as Array<{ report_id: string; finished_at: string | null }>)
          .filter((a) => Date.parse(a.finished_at ?? '') > (queuedAt.get(a.report_id) ?? Infinity))
          .map((a) => a.report_id),
      )
      if (done.size) {
        queuedReports = queuedReports.filter((r) => !done.has(r.id))
        stale.push(...done)
      }
    }
    // A queued report that was fixed, dismissed or deleted meanwhile leaves the queue.
    if (stale.length) await db.from('work_queue').delete().eq('lane_id', lane.id).in('report_id', stale)
  }

  // The other reports of a combined fix queued here are spoken for: not ranked on their own.
  // So is a report queued with a person's text: an older daemon must not take it without the text.
  const inCombined = new Set([...combinedOf.keys(), ...[...combinedOf.values()].flat(), ...answerOf.keys()])
  if (inCombined.size) ranked.splice(0, ranked.length, ...ranked.filter((r) => !inCombined.has(r.id)))
  const ids = [...new Set([...queuedReports.map((r) => r.id), ...ranked.map((r) => r.id)])]
  if (ids.length === 0) return []
  const claimed = await activeWorkClaims(db, ids, now)
  if ('error' in claimed) throw new Error(`work claims read failed: ${claimed.error}`)
  const elsewhere = ranked.length ? await queuedForLocalLanes(db, ranked.map((r) => r.id), lane.id, now) : { ids: new Set<string>() }
  if ('error' in elsewhere) throw new Error(`work queues read failed: ${elsewhere.error}`)
  const inflight = new Set<string>()
  const attempts = new Map<string, AttemptLite[]>()
  const endedRows: Array<{ report_id: string | null; outcome: string | null; failure_kind: string | null; finished_at: string | null; account_spent?: boolean | null }> = []
  // Skipped runs (6 h) and machine failures (24 h) in one read; each check keeps its own window.
  const endedSince = new Date(now.getTime() - REPORT_INFRA_WINDOW_MS).toISOString()
  for (const part of chunks(ids)) {
    const [jobs, att, skips] = await Promise.all([
      db.from('fix_dispatch_jobs').select('report_id').in('report_id', part).in('status', ['queued', 'running']),
      db.from('fix_attempts').select(ATTEMPT_COLUMNS).in('report_id', part),
      selectWithFallback<unknown[]>((cols) => db.from('work_claims').select(cols).in('report_id', part).or('outcome.eq.skipped,failure_kind.eq.infra').gte('finished_at', endedSince), 'report_id, outcome, failure_kind, finished_at, account_spent', 'report_id, outcome, failure_kind, finished_at'),
    ])
    if (jobs.error) throw new Error(`dispatch jobs read failed: ${jobs.error.message}`)
    if (att.error) throw new Error(`fix attempts read failed: ${att.error.message}`)
    if (skips.error) throw new Error(`skipped claims read failed: ${skips.error.message}`)
    for (const j of (jobs.data ?? []) as Array<{ report_id: string }>) inflight.add(j.report_id)
    for (const a of (att.data ?? []) as AttemptLite[]) attempts.set(a.report_id, [...(attempts.get(a.report_id) ?? []), a])
    endedRows.push(...((skips.data ?? []) as typeof endedRows))
  }
  // A report the worker just skipped waits SKIPPED_COOLDOWN_MS, queued or not:
  // the same skip would come straight back.
  const skipped = recentlySkipped(endedRows, now)
  // A report whose own runs keep failing on the machine leaves the ranked list (not the queue).
  const looping = infraLoopingReports(endedRows, now)
  const free = (id: string) => !claimed.ids.has(id) && !inflight.has(id) && !skipped.has(id)
  // A queued report waits (it stays queued) while anything else works on it:
  // a claim, a cloud dispatch, or a live run or open PR. The 7-day cooldown
  // does not apply to it: a person put it there.
  queuedReports = queuedReports.filter((r) => free(r.id) && !hasLiveAttempt(attempts.get(r.id) ?? []))
  // Review r3 P1-2: one budget per report across every automatic path (report-auto-budget.ts). A
  // person's own queue entry runs anyway (and counts); a key's entry or a run put back is automatic.
  const overBudget = (r: CandidateReport) => automaticFixRefusal(attempts.get(r.id) ?? [], r.custom_metadata ?? null, r.reopened_at ?? null)
  const heldQueued = queuedReports.filter((r) => !queuedByPerson.has(r.id) && overBudget(r))
  if (heldQueued.length) queuedReports = queuedReports.filter((r) => !heldQueued.includes(r))
  const queuedIds = new Set(queuedReports.map((r) => r.id))
  const busyGroups = await busyReportGroups(db, ranked, queuedReports, (id) => !free(id) || hasLiveAttempt(attempts.get(id) ?? []))
  // The agent gave the same no-PR answer twice in a row: a person decides now
  // (repeated-verdict.ts). A person can still queue it; the queue is theirs.
  const rest = onePerGroup(
    ranked.filter((r) => !queuedIds.has(r.id) && !elsewhere.ids.has(r.id) && free(r.id) && !looping.has(r.id) && !hasLiveAttempt(attempts.get(r.id) ?? []) && !inLocalCooldown(attempts.get(r.id) ?? [], now) && !repeatedAgentVerdict(attempts.get(r.id) ?? []) && !waitingOnOwner(r.custom_metadata as Record<string, unknown> | null) && !overBudget(r)),
    busyGroups,
  )
  // The stop is stored once per report (the bug then says "Your decision" with the counts); a report
  // already stopped is skipped silently. Only free reports nothing else is working on.
  const newlyHeld = [...heldQueued, ...ranked.filter((r) => free(r.id) && !hasLiveAttempt(attempts.get(r.id) ?? []) && overBudget(r))].filter((r) => !activeAutoPause(r.custom_metadata, r.reopened_at ?? null))
  for (const r of newlyHeld.slice(0, 5)) {
    const refusal = overBudget(r)
    if (refusal) await storeAutoPause(db as never, { reportId: r.id, projectId: lane.project_id, why: refusal.why, now })
  }
  return [...queuedReports.map((r) => ({ ...r, fromQueue: true })), ...rest.map((r) => ({ ...r, fromQueue: false }))]
}

/**
 * Duplicate groups with a member being fixed: one in 'fixing' (a fix in flight
 * or an open PR), one this lane's candidates show as taken (`taken`), or one a
 * person queued in this lane. A read error leaves no group busy: the cost is a
 * second fix of a duplicate, never a lane that claims nothing.
 */
async function busyReportGroups(db: Db, ranked: readonly CandidateReport[], queued: readonly CandidateReport[], taken: (id: string) => boolean): Promise<Set<string>> {
  const busy = new Set<string>()
  for (const r of [...ranked, ...queued]) if (r.report_group_id && (taken(r.id) || queued.includes(r))) busy.add(r.report_group_id)
  const groups = [...new Set(ranked.map((r) => r.report_group_id).filter((g): g is string => !!g))].filter((g) => !busy.has(g))
  for (const part of chunks(groups)) {
    const { data, error } = await db.from('reports').select('report_group_id').in('report_group_id', part).eq('status', 'fixing')
    if (error) continue
    for (const row of (data ?? []) as Array<{ report_group_id: string | null }>) if (row.report_group_id) busy.add(row.report_group_id)
  }
  return busy
}

/**
 * A combined fix's other reports (ADR 0111): each one still open and free gets
 * a child claim under the lead claim, so no other lane or cloud fix takes it
 * (uq_work_claims_active_report). One closed, fixed or taken meanwhile drops
 * out; the lead's fix goes on. Returns the reports that went in.
 */
async function claimCombinedChildren(
  db: Db,
  lead: { claimId: string; reportId: string; laneId: string; hostId: string; projectId: string; leaseUntil: string; now: Date; madeBy: { model: string | null; agent: string | null } },
  ids: readonly string[],
): Promise<string[]> {
  const want = [...new Set(ids)].filter((id) => id !== lead.reportId).slice(0, TOGETHER_MAX_PER_PR - 1)
  if (want.length === 0) return []
  const [reps, atts, jobs, upkeep] = await Promise.all([
    db.from('reports').select('id, project_id, status, lane, category, user_category, user_intent, category_confirmed_at, stage1_classification, stage2_analysis').in('id', want),
    db.from('fix_attempts').select(ATTEMPT_COLUMNS).in('report_id', want),
    db.from('fix_dispatch_jobs').select('report_id').in('report_id', want).in('status', ['queued', 'running']),
    upkeepReports(db as never, want),
  ])
  if (reps.error || atts.error || jobs.error) {
    wlog.warn('combined fix: its other reports could not be read; the lead runs alone', { claimId: lead.claimId })
    return []
  }
  const attempts = new Map<string, AttemptLite[]>()
  for (const a of (atts.data ?? []) as AttemptLite[]) attempts.set(a.report_id, [...(attempts.get(a.report_id) ?? []), a])
  const facts = { projectId: lead.projectId, attempts, inFlight: new Set(((jobs.data ?? []) as Array<{ report_id: string }>).map((j) => j.report_id)), claimed: new Set<string>(), hasRepo: true, upkeep }
  const byId = new Map(((reps.data ?? []) as Array<{ id: string; project_id: string; status: string | null }>).map((r) => [r.id, r]))
  const went: string[] = []
  for (const id of want) {
    if (togetherSkip(byId.get(id), id, facts)) continue
    // Each child names the lead's model too (ADR 0102): the same run wrote all of them.
    const base = { kind: 'fix', lane_id: lead.laneId, host_id: lead.hostId, project_id: lead.projectId, report_id: id, status: 'active', from_queue: true, lease_until: lead.leaseUntil, claimed_at: lead.now.toISOString(), combined_into: lead.claimId }
    let { data, error } = await db.from('work_claims').insert({ ...base, ...lead.madeBy }).select('id').single()
    if (error?.code === '42703' || error?.code === 'PGRST204') ({ data, error } = await db.from('work_claims').insert(base).select('id').single())
    // 23505: another lane or worker holds it now; it drops out of this fix. So does one a cloud fix just started on.
    if (!error) {
      const yields = await claimYieldsToCloudFix(db, (data as { id: string }).id, id).catch((e: unknown) => {
        wlog.warn('combined fix: a child claim could not be checked', { claimId: lead.claimId, reportId: id, err: e instanceof Error ? e.message : String(e) })
        return true
      })
      if (!yields) went.push(id)
    } else if (error.code !== '23505') wlog.warn('combined fix: a child claim was not stored', { claimId: lead.claimId, reportId: id, err: error.message })
  }
  return went
}

/** What the agent needs, so the worker makes no admin reads: the report, its fix packet and what earlier attempts did. */
async function claimPayload(db: Db, reportId: string, combined: readonly string[] = [], answer?: Record<string, unknown>) {
  const { data: report, error } = await db.from('reports').select(REPORT_DETAIL_COLUMNS).eq('id', reportId).maybeSingle()
  if (error || !report) throw new Error(`report read failed: ${error?.message ?? 'not found'}`)
  const row = report as Record<string, unknown>
  const { data: att } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('report_id', reportId).order('created_at', { ascending: false }).limit(10)
  const attempts = (att ?? []) as Array<AttemptLite & { id: string }>
  const withPr = attempts.slice(0, 3).filter((a) => a.pr_url)
  const reviews = new Map<string, { verdict: string | null; summary: string | null; findings: unknown }>()
  if (withPr.length) {
    const { data: rv } = await db
      .from('fix_reviews')
      .select('fix_attempt_id, verdict, summary, findings, completed_at')
      .in('fix_attempt_id', withPr.map((a) => a.id))
      .eq('status', 'completed')
      .order('completed_at', { ascending: false })
    for (const r of (rv ?? []) as Array<{ fix_attempt_id: string; verdict: string | null; summary: string | null; findings: unknown }>) {
      if (!reviews.has(r.fix_attempt_id)) reviews.set(r.fix_attempt_id, r)
    }
  }
  // A known native SDK error (ADR 0086): its checks, an open native_config finding first.
  const nativePlaybook = await nativePlaybookForReport(db, playbookSource(row), { quoteEvidence: true })
  let fixPacket: string | null = null
  // A combined fix (ADR 0111): one packet, one section per report, the lead first.
  let others: Array<Record<string, unknown>> = []
  if (combined.length) {
    const { data: rows } = await db.from('reports').select(REPORT_DETAIL_COLUMNS).in('id', [...combined])
    const byId = new Map(((rows ?? []) as Array<Record<string, unknown>>).map((r) => [String(r.id), r]))
    others = combined.map((id) => byId.get(id)).filter((r): r is Record<string, unknown> => !!r)
  }
  // Looked for once per report: the packet has them, and so does the claim.
  const [notice, ...otherNotices] = [row, ...others].map((r) => fixPacketNotice(r))
  try {
    // The worker's own prompt carries the task (buildLocalPrompt): no second one here.
    const lead = fixPacketContextFromReport(row, { nativePlaybook, agentNotice: notice })
    fixPacket = others.length
      ? composeTogetherPacket([lead, ...others.map((r, i) => fixPacketContextFromReport(r, { agentNotice: otherNotices[i] }))], { task: 'none' })
      : composeFixPacket(lead, { task: 'none' })
  } catch {
    fixPacket = null
  }
  const s2 = (row.stage2_analysis as { rootCause?: string | null } | null) ?? null
  // The worker puts these in its prompt when there is no packet: the same cleaned text as in the packet.
  const clean = reportForModel({ summary: row.summary, description: row.description, reproduction_steps: row.reproduction_steps, root_cause: s2?.rootCause })
  const asked = personAnswerOf({ person_answer: answer })
  return {
    report: {
      id: row.id,
      project_id: row.project_id,
      summary: clean.summary ?? null,
      description: clean.description ?? null,
      category: row.category ?? null,
      severity: row.severity ?? null,
      status: row.status ?? null,
      // A commit an agent names as the fix must be newer than this (ADR 0082).
      created_at: row.created_at ?? null,
      component: typeof row.component === 'string' ? textForModel(row.component) : null,
      fix_packet: fixPacket,
      // The packet's warnings once more: the worker puts the packet in a data block, and these before it.
      agent_notice: numberedNotices([notice ?? '', ...otherNotices]),
      // The other reports this run fixes in the same pull request (ADR 0111); absent for one report.
      ...(others.length ? { combined: others.map((r) => ({ id: String(r.id), summary: typeof r.summary === 'string' ? textForModel(r.summary) : null })) } : {}),
      // Ask for changes: the person's text, for the daemon's prompt (only a host that takes person_answer gets such a claim).
      ...(asked ? { person_answer: personAnswerForDaemon(asked) } : {}),
      reproduction_steps: Array.isArray(clean.reproduction_steps) ? clean.reproduction_steps : [],
      stage2_analysis: s2 ? { rootCause: clean.root_cause ?? null } : null,
      fix_attempts: attempts,
    },
    earlier: attempts.slice(0, 3).map((a) => {
      const r = reviews.get(a.id)
      return {
        createdAt: a.created_at,
        prUrl: a.pr_url,
        verdict: r?.verdict ?? null,
        summary: r?.summary ?? null,
        findings: Array.isArray(r?.findings) ? (r!.findings as unknown[]).slice(0, 10) : [],
        note: a.error ?? null,
      }
    }),
  }
}

async function claim(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const keyId = c.get('apiKeyId') as string
  const userId = c.get('userId') as string
  const rate = await deps.claimRateLimit(db, `work:${keyId}:claim`, CLAIMS_PER_MINUTE, 60)
  if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 60, err(c, 'RATE_LIMITED', 'Too many claims; wait a minute.', 429))
  const body = (await c.req.json().catch(() => ({}))) as { laneId?: unknown }
  const own = await ownLane(db, c, typeof body.laneId === 'string' ? body.laneId : '')
  if (own instanceof Refusal) return own.response
  const { lane, host } = own
  const access = await deps.access(c, db, userId, lane.project_id)
  if (!access.allowed || access.role === 'viewer') return err(c, 'FORBIDDEN', 'This key can no longer run fixes for that app.', 403)

  await expireLeases(db, lane.project_id, now)
  const cfg = laneConfigFromRow(lane)
  const { data: active, error: activeErr } = await db
    .from('work_claims')
    .select('id')
    .eq('lane_id', lane.id)
    .eq('status', 'active')
    .gt('lease_until', now.toISOString())
  if (activeErr) return err(c, 'DB_ERROR', 'Could not read the lane\'s claims.', 500)
  const block = laneClaimBlock(cfg, ((active ?? []) as unknown[]).length, now)
  if (block) return c.json({ ok: true, data: { claim: null, reason: block } })
  // ADR 0109: account_spent runs neither count nor break the streak (a database without the column reads as before).
  const { data: recentRuns } = await selectWithFallback<unknown[]>(
    (cols) => db.from('work_claims').select(cols).eq('lane_id', lane.id).not('finished_at', 'is', null).order('claimed_at', { ascending: false }).limit(8),
    'failure_kind, detail, finished_at, account_spent',
    'failure_kind, detail, finished_at',
  )
  const backoff = laneInfraBackoff((recentRuns ?? []) as Array<{ failure_kind: string | null; detail: string | null; finished_at: string | null; account_spent?: boolean | null }>, now)
  if (backoff) return c.json({ ok: true, data: { claim: null, reason: backoff } })
  const leaseUntil = new Date(now.getTime() + WORK_LEASE_MS).toISOString()
  // A first-time user test someone pressed Run now on goes before the lane's own work.
  if ((host.takes ?? []).includes('fresh_eyes')) {
    let fe
    try {
      fe = await claimFreshEyes(db, lane, host, now, leaseUntil, deps.freshEyes())
    } catch (e) {
      wlog.warn('fresh-eyes claim failed', { laneId: lane.id, err: e instanceof Error ? e.message : String(e) })
      return err(c, 'DB_ERROR', 'Could not read the queued tests. Try again in a minute.', 503)
    }
    if (fe) {
      // The answer may hold test-account passwords: never cached, shown once.
      if (fe.target.accounts.length) c.header('Cache-Control', 'no-store')
      return c.json({ ok: true, data: { claim: { id: fe.claimId, kind: 'fresh_eyes', laneId: lane.id, projectId: lane.project_id, leaseUntil, model: null, freshEyes: fe.target } } })
    }
  }
  // A Screens capture someone pressed Capture now on (ADR 0079), for a daemon that drives an emulator.
  // A website's signed-in pages (ADR 0110) go to a daemon that says it takes them ('screens_web').
  if ((host.takes ?? []).includes(CAPTURE_TAKE) || (host.takes ?? []).includes(CAPTURE_WEB_TAKE)) {
    let cap
    try {
      const capDeps = deps.capture ?? defaultCaptureClaimDeps
      // A signed-in check's account is made under the first-time user test's grant rules (ADR 0110).
      cap = await claimCapture(db, lane, host, now, leaseUntil, { ...capDeps, account: capDeps.account ?? ((d, row, h, at, o) => webCaptureAccount(d, row, h, at, deps.freshEyes(), o)) })
    } catch (e) {
      wlog.warn('capture claim failed', { laneId: lane.id, err: e instanceof Error ? e.message : String(e) })
      return err(c, 'DB_ERROR', 'Could not read the queued captures. Try again in a minute.', 503)
    }
    if (cap) {
      // The answer holds the build's download address, or a test account's password: never cached, shown once.
      c.header('Cache-Control', 'no-store')
      return c.json({ ok: true, data: { claim: { id: cap.claimId, kind: 'capture', laneId: lane.id, projectId: lane.project_id, leaseUntil, model: null, capture: cap.target } } })
    }
  }
  // Code work below (a fix, a conflict, an audit) only where codeWorkRefusal allows it: the same
  // rule as review follow-ups and the heartbeat's capturesOnly (2026-12-05). Captures and
  // first-time user tests above run no code. The work_claims insert trigger refuses a code claim
  // on a "Captures only" lane too (migration 20261204720000).
  const noCode = codeWorkRefusal(lane, host)
  if (noCode?.kind === 'captures_only') {
    return c.json({ ok: true, data: { claim: null, reason: 'Nothing to work on: this lane takes captures and first-time user tests only, and none is waiting.' } })
  }
  // Safety stops and kill switches (ADR 0092): no code work while the app,
  // or this lane, is stopped. Captures and first-time user tests above change
  // no code, so they still run. The work_claims insert trigger refuses it too.
  const safety = await (deps.safety ?? defaultWorkRouteDeps.safety!)(db, lane.project_id, lane.id)
  if (!safety.allowed) return c.json({ ok: true, data: { claim: null, reason: safety.reason, safety: safety.code } })
  // A machine with no working sandbox and no explicit "sandbox": "off" (none, unreported, unknown)
  // takes no code work (hostMayRunCode). A safety stop says so first.
  if (noCode) return c.json({ ok: true, data: { claim: null, reason: noCode.reason, sandbox: 'required' } })
  // The repo needs a person first (noAgentReason, the same answer as fix-worker's gate): no fix,
  // conflict, audit or skill round. Asked before the queue is read, so a queued fix waits as it is:
  // no claim, no failed try, no cooldown, and the lane asks again after its idle wait.
  const needsPerson = await noAgentReason(db, lane.project_id)
  if (needsPerson) return c.json({ ok: true, data: { claim: null, reason: needsPerson } })
  // Unreadable: hand out nothing. An error, not "nothing to do", so this lane asks again in two minutes
  // instead of fifteen. Only this app's code work waits: captures and tests went out above, and each
  // lane reads its own app.
  if (needsPerson === null) {
    wlog.warn('AI and agents findings unreadable; no code work handed out', { laneId: lane.id, projectId: lane.project_id })
    return err(c, 'DB_ERROR', NO_AGENT_UNREADABLE, 503)
  }
  // The model and coding agent this claim runs with (ADR 0102): lanes change model, the claim keeps the one that did the work.
  const madeBy = laneMadeBy(lane, cfg)
  if (cfg.mode === 'conflicts') return claimConflictMode(c, db, lane, now, leaseUntil, cfg, madeBy)
  // C2: a machine running its agents without the sandbox runs no code-read audit (security work).
  if (cfg.mode === 'audit' && hostRunsUnsandboxed(host.status)) {
    return c.json({ ok: true, data: { claim: null, reason: unsandboxedRefusal(host.hostname, 'audit'), sandbox: 'required' } })
  }
  if (cfg.mode === 'audit') return claimAuditMode(c, db, lane, host, now, leaseUntil, cfg, madeBy)

  const queuedAsks: Array<{ askId: string; reportId: string }> = []
  let candidates
  try {
    candidates = await claimCandidates(db, lane, now, { together: (host.takes ?? []).includes(FIX_TOGETHER_TAKE), answers: (host.takes ?? []).includes(PERSON_ANSWER_TAKE), asks: queuedAsks })
  } catch (e) {
    wlog.warn('claim candidates unreadable', { laneId: lane.id, err: e instanceof Error ? e.message : String(e) })
    return err(c, 'DB_ERROR', 'Could not read what the lane may take. Try again in a minute.', 503)
  }
  // C2: a machine running its agents without the sandbox takes no security or high-risk report
  // (unknown risk counts as high): not from the queue, not on its own, not as part of a combined
  // fix, not as a pull request to continue.
  let securityHeld = 0
  if (hostRunsUnsandboxed(host.status)) {
    let security: Set<string>
    try {
      security = await unsandboxedHeldIds(db, [...candidates.flatMap((r) => [r.id, ...(r.combined ?? [])]), ...queuedAsks.map((q) => q.reportId)])
    } catch (e) {
      wlog.warn('security check of claim candidates failed', { laneId: lane.id, err: e instanceof Error ? e.message : String(e) })
      return err(c, 'DB_ERROR', 'Could not read what the lane may take. Try again in a minute.', 503)
    }
    const before = candidates.length + queuedAsks.length
    candidates = candidates.filter((r) => !security.has(r.id) && !(r.combined ?? []).some((id) => security.has(id)))
    queuedAsks.splice(0, queuedAsks.length, ...queuedAsks.filter((q) => !security.has(q.reportId)))
    securityHeld = before - candidates.length - queuedAsks.length
  }
  // What a person asked to change in an open pull request goes first (MB-007).
  for (const q of (host.takes ?? []).includes(CONTINUE_PR_TAKE) ? queuedAsks : []) {
    const taken = await claimAsk(db as never, lane, q, now, async () => {
      const row = { kind: 'fix', lane_id: lane.id, host_id: host.id, project_id: lane.project_id, report_id: q.reportId, status: 'active', from_queue: true, lease_until: leaseUntil, claimed_at: now.toISOString(), updated_at: now.toISOString(), person_answer: { kind: 'changes', ask: q.askId } }
      const { data, error } = await db.from('work_claims').insert({ ...row, ...madeBy }).select('id').single()
      if (error && error.code !== '23505') wlog.warn('ask claim not stored', { askId: q.askId, err: error.message })
      return (data as { id: string } | null)?.id ?? null
    }, deps.readPull)
    if (!taken) continue
    return c.json({ ok: true, data: { claim: { id: taken.claimId, kind: 'fix', laneId: lane.id, projectId: lane.project_id, leaseUntil, fromQueue: true, model: cfg.model, agent: laneAgentOf(lane), report: { id: q.reportId }, continue: taken.target } } })
  }
  // A drift finding whose saved removals wait for a person on Security is never handed out (drift-confirm.ts).
  const waitingDrift = await driftConfirmBlocks(db as never, candidates.map((r) => r.id))
  if (waitingDrift.size) candidates = candidates.filter((r) => !waitingDrift.has(r.id))
  // Nor is the report of an upkeep run (ADR 0161): its pull request is a person's.
  const upkeepIds = await upkeepReports(db as never, candidates.map((r) => r.id))
  if (upkeepIds.size) candidates = candidates.filter((r) => !upkeepIds.has(r.id))
  // Owner decision (b), 2026-12-05: the lane's own picks (never its queue)
  // wait while their source rarely ships or enough of Mushi's own fixes wait on a person. Said, not skipped.
  const asks = await askCapForLane(db as never, lane.project_id, candidates.filter((r) => !r.fromQueue).map(laneAskRow))
  if (asks.held.size) candidates = candidates.filter((r) => r.fromQueue || !asks.held.has(r.id))
  // The owner's attention budget (operators' feature attention_budget): the lane's own picks wait too while
  // what already waits for the owner is over their weekly time. Its queue (a person's choice) never does.
  const ownPicks = candidates.filter((r) => !r.fromQueue).map((r) => r.id)
  const attention = await attentionForLane(db as never, lane.project_id, ownPicks)
  if (attention.held.size) candidates = candidates.filter((r) => r.fromQueue || !attention.held.has(r.id))
  const won = await claimFirstFree(candidates, async (r) => {
    // Ask for changes: the claim keeps the person's text, so a machine failure puts it back in the queue with it.
    const base = { kind: 'fix', lane_id: lane.id, host_id: host.id, project_id: lane.project_id, report_id: r.id, status: 'active', from_queue: r.fromQueue, lease_until: leaseUntil, claimed_at: now.toISOString(), ...(r.personAnswer ? { person_answer: r.personAnswer } : {}) }
    let { data, error } = await db.from('work_claims').insert({ ...base, ...madeBy }).select('id').single()
    // Before migration 20261204500000 the columns are missing: claim without them rather than stop the worker.
    if (error?.code === '42703' || error?.code === 'PGRST204') ({ data, error } = await db.from('work_claims').insert(base).select('id').single())
    if (error?.code === '23505') return { won: false as const }
    if (error || !data) throw new Error(`claim insert failed: ${error?.message ?? 'no row'}`)
    const claimId = (data as { id: string }).id
    return (await claimYieldsToCloudFix(db, claimId, r.id)) ? { won: false as const } : { won: true as const, claimId }
  }).catch((e: unknown) => e as Error)
  if (won instanceof Error) {
    wlog.error('claim failed', { laneId: lane.id, err: won.message })
    return err(c, 'DB_ERROR', 'The claim could not be stored. Try again in a minute.', 500)
  }
  if (!won) {
    // Nothing else free, and the lane's own picks wait: say why (never a silent "nothing to work on").
    if (asks.reason) return c.json({ ok: true, data: { claim: null, reason: asks.reason, readyToDraft: asks.held.size } })
    if (attention.reason) return c.json({ ok: true, data: { claim: null, reason: attention.reason, readyToDraft: attention.held.size } })
    if (securityHeld > 0) return c.json({ ok: true, data: { claim: null, reason: unsandboxedRefusal(host.hostname, 'security') } })
    const upkeep = cfg.mode === 'fix' && !takesQueueOnly(lane.min_severity) ? await claimUpkeep(db, lane, host, { now, leaseUntil, userId, madeBy }) : null
    if (upkeep) return c.json({ ok: true, data: { claim: { id: upkeep.claimId, kind: 'upkeep', laneId: lane.id, projectId: lane.project_id, leaseUntil, model: cfg.model, agent: 'cursor', upkeep: upkeep.upkeep } } })
    const reason = cfg.mode === 'skill'
      ? "Nothing to work on: no skill-run round waits in this lane's queue."
      : takesQueueOnly(lane.min_severity)
        ? "Nothing to work on: this lane takes only its queue, and no queued report is free."
        : 'Nothing to work on: no queued or open report is free.'
    return c.json({ ok: true, data: { claim: null, reason } })
  }
  if (won.candidate.fromQueue) await db.from('work_queue').delete().eq('lane_id', lane.id).eq('report_id', won.candidate.id)
  else {
    asks.started(laneAskRow(won.candidate))
    attention.started(won.candidate.id)
  }
  const combined = won.candidate.combined?.length
    ? await claimCombinedChildren(db, { claimId: won.claimId, reportId: won.candidate.id, laneId: lane.id, hostId: host.id, projectId: lane.project_id, leaseUntil, now, madeBy }, won.candidate.combined)
    : []

  let payload
  try {
    payload = await claimPayload(db, won.candidate.id, combined, won.candidate.personAnswer)
  } catch (e) {
    // Give the claim back: the worker cannot work without the report.
    await db.from('work_claims').update({ status: 'done', outcome: 'skipped', finished_at: now.toISOString(), detail: 'The report could not be read.' }).or(`id.eq.${won.claimId},combined_into.eq.${won.claimId}`)
    wlog.warn('claimed report unreadable', { claimId: won.claimId, err: e instanceof Error ? e.message : String(e) })
    return err(c, 'DB_ERROR', 'The claimed report could not be read; the claim was given back.', 503)
  }
  return c.json({
    ok: true,
    data: {
      // `agent`: the lane's coding agent (ADR 0080); a daemon that predates it ignores the field.
      claim: { id: won.claimId, kind: 'fix', laneId: lane.id, projectId: lane.project_id, leaseUntil, fromQueue: won.candidate.fromQueue, model: cfg.model, agent: laneAgentOf(lane), ...payload },
    },
  })
}

type MadeBy = { model: string | null; agent: string | null }

/**
 * What a claim records as its maker (ADR 0102). A lane with no model runs its
 * coding agent's own default: the claim says so ("<agent> default") instead
 * of leaving the record blank, so the model record still counts it.
 * @internal Exported for tests.
 */
export function laneMadeBy(lane: LaneRow, cfg: LaneConfig): MadeBy {
  const agent = laneAgentOf(lane) ?? null
  const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim().slice(0, 120) : null
  return { model: model ?? (agent ? `${agent} default` : "worker's agent default"), agent }
}

/** A `conflicts` lane (ADR 0049): one merge-queue conflict of its clone's repository, under the cap of 2 agents per PR. */
async function claimConflictMode(c: Ctx, db: Db, lane: LaneRow, now: Date, leaseUntil: string, cfg: LaneConfig, madeBy: MadeBy): Promise<Response> {
  let res
  try {
    res = await claimConflict(db, lane, now, leaseUntil, madeBy)
  } catch (e) {
    wlog.warn('conflict claim failed', { laneId: lane.id, err: e instanceof Error ? e.message : String(e) })
    return err(c, 'DB_ERROR', 'Could not read the merge queue. Try again in a minute.', 503)
  }
  if ('reason' in res) return c.json({ ok: true, data: { claim: null, reason: res.reason } })
  const k = res.claim
  return c.json({
    ok: true,
    data: {
      claim: {
        id: k.claimId,
        kind: 'conflict',
        laneId: lane.id,
        projectId: lane.project_id,
        leaseUntil,
        model: cfg.model,
        agent: laneAgentOf(lane),
        conflict: { queueId: k.queueId, repo: k.repo, prNumber: k.prNumber, headRef: k.headRef, headSha: k.headSha, prUrl: k.prUrl },
      },
    },
  })
}

/** An `audit` lane (ADR 0050): one audit pass, while the app's hourly audit cap has room. The worker picks the screen itself. */
async function claimAuditMode(c: Ctx, db: Db, lane: LaneRow, host: HostRow, now: Date, leaseUntil: string, cfg: LaneConfig, madeBy: MadeBy): Promise<Response> {
  // One pass per lane at a time, whatever its concurrency: a pass owns the
  // lane's audit worktree and its list of screens done on the machine.
  const { data: running, error: runErr } = await db
    .from('work_claims')
    .select('id')
    .eq('lane_id', lane.id)
    .eq('kind', 'audit')
    .eq('status', 'active')
    .gt('lease_until', now.toISOString())
    .limit(1)
  if (runErr) return err(c, 'DB_ERROR', "Could not read the lane's claims.", 500)
  if (((running ?? []) as unknown[]).length > 0) return c.json({ ok: true, data: { claim: null, reason: 'An audit lane runs one pass at a time.' } })
  const filed = await auditFiledLastHour(db, lane.project_id, now)
  if (filed === null) return err(c, 'DB_ERROR', "Could not read the audit's hourly count. Try again in a minute.", 503)
  // ADR 0063: at the app's open cap the lane only rechecks (once a day, no model); new findings would only wait.
  const backlog = await codeAuditBacklog(db, lane.project_id)
  if (!backlog) return err(c, 'DB_ERROR', 'Could not read the open code-audit count. Try again in a minute.', 503)
  const { data: recheckRow } = await db.from('work_lanes').select('audit_rechecked_at').eq('id', lane.id).maybeSingle()
  const recheck = auditRecheckDue((recheckRow as { audit_rechecked_at?: string | null } | null)?.audit_rechecked_at, now)
  const backlogFull = backlog.open >= backlog.cap
  if (backlogFull && !recheck) {
    return c.json({ ok: true, data: { claim: null, reason: `This app has ${backlog.open} open code-audit reports (its cap is ${backlog.cap}); the audit waits until some are fixed or closed.` } })
  }
  if (filed >= AUDIT_FINDINGS_PER_HOUR && !recheck) {
    return c.json({ ok: true, data: { claim: null, reason: `This app already filed ${AUDIT_FINDINGS_PER_HOUR} code-audit findings in the last hour.` } })
  }
  const auditBase = { kind: 'audit', report_id: null, lane_id: lane.id, host_id: host.id, project_id: lane.project_id, status: 'active', lease_until: leaseUntil, claimed_at: now.toISOString() }
  let { data, error } = await db.from('work_claims').insert({ ...auditBase, ...madeBy }).select('id').single()
  if (error?.code === '42703' || error?.code === 'PGRST204') ({ data, error } = await db.from('work_claims').insert(auditBase).select('id').single())
  if (error || !data) return err(c, 'DB_ERROR', 'The claim could not be stored. Try again in a minute.', 500)
  // The recheck is handed out once per 20 h, done or not: a worker older than
  // ADR 0063 never posts it, and would otherwise get a model pass on every claim
  // while the backlog is full (its findings only land in code_audit_deferred).
  if (recheck) await db.from('work_lanes').update({ audit_rechecked_at: now.toISOString() }).eq('id', lane.id)
  return c.json({
    ok: true,
    data: {
      claim: {
        id: (data as { id: string }).id,
        kind: 'audit',
        laneId: lane.id,
        projectId: lane.project_id,
        leaseUntil,
        model: cfg.model,
        agent: laneAgentOf(lane),
        audit: {
          reviewModel: lane.review_model,
          findingsLeft: Math.max(0, AUDIT_FINDINGS_PER_HOUR - filed),
          // The worker rechecks every open finding first; with no room it proposes nothing.
          recheck,
          propose: !backlogFull && filed < AUDIT_FINDINGS_PER_HOUR,
          backlog,
        },
      },
    },
  })
}

/** A capture claim's APK, at a fresh address (GitHub's lasts about a minute). */
async function captureApk(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const own = await ownClaim(db, c, c.req.param('id') ?? '')
  if (own instanceof Refusal) return own.response
  if (own.kind !== 'capture') return err(c, 'VALIDATION_ERROR', 'Only a capture claim has a build to download.', 400)
  if (own.status !== 'active' || Date.parse(own.lease_until) <= deps.now().getTime()) return err(c, 'LEASE_LOST', 'This claim already ended.', 409)
  const url = await captureApkUrl(db, own, deps.capture ?? defaultCaptureClaimDeps)
  if (!url) return err(c, 'BUILD_GONE', "GitHub did not hand over the app's build. Press Capture now again.", 409)
  c.header('Cache-Control', 'no-store')
  return c.json({ ok: true, data: { apkUrl: url } })
}

async function renew(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const own = await ownClaim(db, c, c.req.param('id') ?? '')
  if (own instanceof Refusal) return own.response
  const leaseUntil = new Date(now.getTime() + WORK_LEASE_MS).toISOString()
  // A combined fix's child claims (ADR 0111) keep the lead's lease.
  const { data } = await db
    .from('work_claims')
    .update({ lease_until: leaseUntil, updated_at: now.toISOString() })
    .or(`id.eq.${own.id},combined_into.eq.${own.id}`)
    .eq('status', 'active')
    .gt('lease_until', now.toISOString())
    .select('id')
  if (!data || !(data as Array<{ id: string }>).some((r) => r.id === own.id)) {
    return err(c, 'LEASE_LOST', 'This claim already ended (its lease ran out or it was finished). Stop work on it; the report may be with another worker.', 409)
  }
  return c.json({ ok: true, data: { leaseUntil } })
}

async function done(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const own = await ownClaim(db, c, c.req.param('id') ?? '')
  if (own instanceof Refusal) return own.response
  const parsed = parseClaimDone(await c.req.json().catch(() => null))
  if (!parsed.ok) return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  const d = parsed.value
  if (own.status !== 'active') return err(c, 'CLAIM_ENDED', `This claim already ended (${own.outcome ?? own.status}).`, 409)
  const askId = await claimAskId(db, own)
  // A run on an ask pushes to an open pull request, as a conflict run does.
  const wrongKind = askId && d.outcome === 'pushed' ? null : outcomeKindRefusal(d.outcome, own.kind)
  if (wrongKind) return err(c, 'VALIDATION_ERROR', wrongKind, 400)
  let fixId: string | null = null
  if (d.fixId) {
    const { data: fix } = await db.from('fix_attempts').select('id, report_id').eq('id', d.fixId).maybeSingle()
    if ((fix as { report_id?: string } | null)?.report_id === own.report_id) fixId = d.fixId
  }
  // What actually ran (ADR 0121): a worker that fell back to another agent or model says so,
  // and the claim then names what ran, keeping the lane's ask beside it.
  const { data: claimModel } = await db.from('work_claims').select('model, agent').eq('id', own.id).maybeSingle()
  const asked = (claimModel as { model?: string | null; agent?: string | null } | null) ?? null
  let model = asked?.model ?? null
  if (d.ranAs) {
    const ran = ranModelLabel(d.ranAs).slice(0, 120)
    if (ran !== model || d.ranAs.agent !== (asked?.agent ?? null)) {
      const moved = await db.from('work_claims').update({ model: ran, agent: d.ranAs.agent, asked_model: model, asked_agent: asked?.agent ?? null }).eq('id', own.id)
      if (missingColumn(moved.error)) await db.from('work_claims').update({ model: ran, agent: d.ranAs.agent }).eq('id', own.id)
      // A fix that already took the lane's model (the quality gate copies it) gets what ran.
      if (fixId && model) await db.from('fix_attempts').update({ llm_model: ran }).eq('id', fixId).eq('llm_model', model)
      model = ran
    }
  }
  // Every fix names the model that wrote it (ADR 0102): the claim's model, only where the fix has none.
  if (fixId && model) await db.from('fix_attempts').update({ llm_model: model }).eq('id', fixId).is('llm_model', null)
  const endFields = {
    status: 'done',
    outcome: d.outcome,
    failure_kind: d.failureKind,
    fix_attempt_id: fixId,
    pr_url: d.prUrl,
    detail: d.detail,
    head_after: own.kind === 'conflict' ? d.headAfter : null,
    finished_at: now.toISOString(),
    updated_at: now.toISOString(),
  }
  const endUpkeep = await upkeepEnding(db, own)
  const endClaim = (fields: Record<string, unknown>) => db.from('work_claims').update(fields).eq('id', own.id).eq('status', 'active').select('id')
  // ADR 0109: which Cursor account paid; a database without the columns yet still ends the claim.
  let endedRes = await endClaim(d.account ? { ...endFields, cursor_account_id: d.account.id, account_spent: d.account.spent } : endFields)
  if (d.account && missingColumn(endedRes.error)) endedRes = await endClaim(endFields)
  const ended = endedRes.data
  if (!ended || (ended as unknown[]).length === 0) return err(c, 'CLAIM_ENDED', 'This claim already ended.', 409)
  // A combined fix (ADR 0111): its other reports' claims end the same way.
  if (own.kind === 'fix') {
    const { error: kidsErr } = await db
      .from('work_claims')
      .update({ status: 'done', outcome: d.outcome, failure_kind: d.failureKind, pr_url: d.prUrl, detail: d.detail, finished_at: now.toISOString(), updated_at: now.toISOString() })
      .eq('combined_into', own.id)
      .eq('status', 'active')
    if (kidsErr && kidsErr.code !== '42703') wlog.warn('combined fix: child claims not ended', { claimId: own.id, err: kidsErr.message })
  }
  if (own.kind === 'conflict') {
    const { data: laneRow } = await db.from('work_lanes').select('name').eq('id', own.lane_id).maybeSingle()
    await endConflictClaim(db, own, d, (laneRow as { name?: string } | null)?.name ?? 'a lane', now)
    return c.json({ ok: true, data: { requeued: false } })
  }
  if (own.kind === 'fresh_eyes') {
    await endFreshEyesRun(db, own.ux_run_id, d.outcome, d.detail, now)
    return c.json({ ok: true, data: { requeued: false } })
  }
  if (own.kind === 'capture') {
    await endCaptureRun(db, own.ux_run_id, d.outcome, d.detail, now)
    return c.json({ ok: true, data: { requeued: false } })
  }
  if (own.kind === 'upkeep') {
    await endUpkeep(d, now)
    return c.json({ ok: true, data: { requeued: false } })
  }
  if (askId) {
    await settleAskClaim(db as never, askId, { headAfter: d.outcome === 'pushed' ? d.headAfter : null, detail: d.detail }, now)
    return c.json({ ok: true, data: { requeued: false } })
  }
  if (d.outcome === 'gone' && own.report_id) await closeGoneReport(db, own.project_id, own.report_id, d.detail ?? '', now, fixId, deps)
  // A spent account's refusal is not the report's: it goes back every time (the worker sets that account aside).
  const requeued = d.failureKind === 'infra' ? await autoRequeue(db, own, d.failureKind, 'requeue', now, { always: d.account?.spent === true }) : false
  return c.json({ ok: true, data: { requeued } })
}

/**
 * A fix claim that ended `gone`: the worker found the report already fixed on
 * the base branch (its own code-audit check no longer reproduces, or the fix
 * is a commit there). Close it as fixed, with the worker's reason as a team
 * note, so no lane spends an agent on it again. Only an open report moves; a
 * failed write is logged, never fatal: the claim already ended.
 *
 * ADR 0082: a code-audit recheck (no fix attempt) is its own proof: a
 * deterministic check that no longer reproduces. A claim that names a fix
 * attempt is an agent's "already fixed"; it closes only when the commit it
 * names is proven here too (on the default branch, newer than the report,
 * changing a file it names). Otherwise the report stays open; the verdict's
 * own "waiting to confirm" event is on the attempt.
 */
async function closeGoneReport(db: Db, projectId: string, reportId: string, reason: string, now: Date, fixId: string | null, deps: WorkRouteDeps): Promise<void> {
  if (fixId) {
    const check = deps.alreadyFixedProof ?? (async (d, t, r) => (await import('../../_shared/agent-verdict.ts')).findAlreadyFixedProof(d as never, t, r))
    const found = await check(db, { attemptId: fixId, reportId, projectId, agent: 'mcp' }, reason).catch(() => ({ proof: null, missing: 'the proof check failed' }))
    if (!found.proof) {
      console.warn('work: gone report left open, the agent verdict is not proven', { reportId, missing: found.missing })
      return
    }
  }
  const { data, error } = await db
    .from('reports')
    .update({ status: 'fixed', fixed_at: now.toISOString() })
    .eq('id', reportId)
    .eq('project_id', projectId)
    .in('status', [...OPEN_FOR_GONE])
    .select('id')
  if (error) {
    console.warn('work: gone report not closed', { reportId, error: cleanText(error.message) })
    return
  }
  if (!data || (data as unknown[]).length === 0) return
  const note = await postTeamNote(db, { projectId, reportId, body: reason || 'Closed by a local worker: already fixed on the base branch.', authorName: 'Local worker' })
  if (!note.ok) console.warn('work: gone note not saved', { reportId, error: cleanText(note.error) })
}

/** The statuses a `gone` claim may close: open ones, never one a person already closed or one in fixing with a live PR. */
const OPEN_FOR_GONE = ['new', 'classified', 'grouped', 'triaged', 'reopened'] as const

/** An audit claim files one finding its worker reproduced with a deterministic check (ADR 0050). */
async function finding(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const own = await ownClaim(db, c, c.req.param('id') ?? '')
  if (own instanceof Refusal) return own.response
  if (own.kind !== 'audit') return err(c, 'VALIDATION_ERROR', 'Only an audit claim files findings.', 400)
  if (own.status !== 'active' || Date.parse(own.lease_until) <= now.getTime()) return err(c, 'CLAIM_ENDED', 'This audit claim already ended; claim again.', 409)
  const parsed = parseAuditFinding(await c.req.json().catch(() => null))
  if (!parsed.ok) return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  const userId = c.get('userId') as string
  const access = await deps.access(c, db, userId, own.project_id)
  if (!access.allowed || access.role === 'viewer') return err(c, 'FORBIDDEN', 'This key can no longer file reports for that app.', 403)
  const { data: laneData, error } = await db.from('work_lanes').select('id, host_id, project_id, name, repo, review_model').eq('id', own.lane_id).maybeSingle()
  if (error || !laneData) return err(c, 'DB_ERROR', 'Could not read the lane.', 500)
  const lane = laneData as ModeLane
  const res = await deps.fileFinding(db, parsed.value, { lane, ownerUserId: userId, now })
  if (!res.ok && res.status === 429) c.header('Retry-After', '3600')
  if (!res.ok) return c.json({ ok: false, error: { code: res.code, message: res.message, ...(res.reportId ? { reportId: res.reportId } : {}) } }, res.status)
  if (res.outcome === 'deferred') return c.json({ ok: true, data: { outcome: 'deferred', reportId: null, queuedLaneId: null } }, 202)
  if (res.outcome === 'filed') {
    await deps
      .logAudit(db, own.project_id, userId, 'report.created', 'report', res.reportId, { source: 'code_audit', lane: lane.name, file: parsed.value.file, rule: parsed.value.rule }, { actorType: 'api_key' })
      .catch(() => {})
  }
  return c.json({ ok: true, data: { outcome: res.outcome, reportId: res.reportId, queuedLaneId: res.queuedLaneId } }, res.outcome === 'filed' ? 201 : 200)
}

/** An audit claim and its lane, for the recheck routes; a Refusal otherwise. */
async function auditClaimLane(c: Ctx, deps: WorkRouteDeps, db: Db, now: Date): Promise<{ own: ClaimRow; lane: ModeLane } | Refusal> {
  const own = await ownClaim(db, c, c.req.param('id') ?? '')
  if (own instanceof Refusal) return own
  if (own.kind !== 'audit') return new Refusal(err(c, 'VALIDATION_ERROR', 'Only an audit claim rechecks findings.', 400))
  if (own.status !== 'active' || Date.parse(own.lease_until) <= now.getTime()) return new Refusal(err(c, 'CLAIM_ENDED', 'This audit claim already ended; claim again.', 409))
  const userId = c.get('userId') as string
  const access = await deps.access(c, db, userId, own.project_id)
  if (!access.allowed || access.role === 'viewer') return new Refusal(err(c, 'FORBIDDEN', 'This key can no longer change reports for that app.', 403))
  const { data: laneData, error } = await db.from('work_lanes').select('id, host_id, project_id, name, repo, review_model').eq('id', own.lane_id).maybeSingle()
  if (error || !laneData) return new Refusal(err(c, 'DB_ERROR', 'Could not read the lane.', 500))
  return { own, lane: laneData as ModeLane }
}

/** ADR 0063: what the audit lane's daily recheck reads. */
async function recheckRead(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const got = await auditClaimLane(c, deps, db, deps.now())
  if (got instanceof Refusal) return got.response
  const list = await recheckList(db, got.own.project_id)
  if (!list) return err(c, 'DB_ERROR', 'Could not read the open code-audit reports. Try again in a minute.', 503)
  return c.json({ ok: true, data: list })
}

/** ADR 0063: the audit lane's recheck result. */
async function recheckWrite(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const got = await auditClaimLane(c, deps, db, now)
  if (got instanceof Refusal) return got.response
  const parsed = parseRecheckBody(await c.req.json().catch(() => null))
  if (!parsed.ok) return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  const out = await applyRecheck(db, { projectId: got.own.project_id, laneId: got.lane.id, laneName: got.lane.name, now }, parsed.value)
  return c.json({ ok: true, data: out })
}

async function revokeSelf(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now().toISOString()
  const keyId = c.get('apiKeyId') as string
  const { error } = await db.from('project_api_keys').update({ is_active: false, revoked_at: now }).eq('id', keyId)
  if (error) return err(c, 'DB_ERROR', 'The key could not be revoked.', 500)
  await db.from('work_hosts').update({ revoked_at: now, updated_at: now }).eq('api_key_id', keyId)
  return c.json({ ok: true, data: { revoked: true } })
}

// ── Console and CLI ─────────────────────────────────────────────────────────

async function listLanes(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now()
  const userId = c.get('userId') as string
  const requested = c.req.query('projectId')
  let projectIds: string[]
  if (requested) {
    if (!UUID_RE.test(requested)) return err(c, 'VALIDATION_ERROR', 'projectId must be a uuid.', 400)
    const access = await deps.access(c, db, userId, requested)
    if (!access.allowed) return err(c, 'NOT_FOUND', 'Project not found', 404)
    projectIds = [requested]
  } else {
    projectIds = await deps.projectIds(c, db, userId)
  }
  const empty = { generatedAt: now.toISOString(), hosts: [], lanes: [], projects: [], flags: [] }
  if (projectIds.length === 0) return c.json({ ok: true, data: empty })

  const lanes: LaneRow[] = []
  for (const part of chunks(projectIds)) {
    const { data, error } = await readLanesWithAgent((cols) => db.from('work_lanes').select(cols).in('project_id', part))
    if (error) {
      if (['42P01', 'PGRST205'].includes((error as { code?: string }).code ?? '')) return c.json({ ok: true, data: empty })
      return err(c, 'DB_ERROR', 'Could not read the lanes.', 500)
    }
    lanes.push(...((data ?? []) as LaneRow[]))
  }
  const hostIds = [...new Set(lanes.map((l) => l.host_id))]
  // An API key limited to some apps sees the machines of those apps' lanes, not all of its owner's machines and keys.
  const limited = keyProjectLimit(userId) !== null
  const [byId, mine] = await Promise.all([
    hostIds.length ? db.from('work_hosts').select(HOST_COLUMNS).in('id', hostIds) : Promise.resolve({ data: [], error: null }),
    limited ? Promise.resolve({ data: [], error: null }) : db.from('work_hosts').select(HOST_COLUMNS).eq('owner_user_id', userId),
  ])
  if (byId.error || mine.error) return err(c, 'DB_ERROR', 'Could not read the workers.', 500)
  const hosts = new Map<string, HostRow>()
  for (const h of [...((byId.data ?? []) as HostRow[]), ...((mine.data ?? []) as HostRow[])]) hosts.set(h.id, h)
  // The caller's worker keys that no live machine uses: minted and never installed, or
  // left by a machine set up again. Only the Workers page lists machines, so such a key
  // was revocable only from the Editor agents page's account keys (2026-12-03: three were missed).
  const { data: keyRows } = limited
    ? { data: [] }
    : await db
      .from('project_api_keys')
      .select('id, key_prefix, label, scopes, created_at, last_seen_at, expires_at')
      .eq('owner_user_id', userId)
      .eq('is_org_scoped', true)
      .eq('is_active', true)
      .limit(200)
  const workerKeys = ((keyRows ?? []) as Array<{ id: string; key_prefix: string | null; label: string | null; scopes: string[] | null; created_at: string; last_seen_at: string | null; expires_at: string | null }>)
    .filter((k) => (k.scopes ?? []).includes('worker:run') && !(k.expires_at && Date.parse(k.expires_at) <= now.getTime()))
  // In use = any unrevoked machine on the key, whoever registered it. A failed read offers no key:
  // revoking a key a machine still runs on stops that worker.
  const inUse = workerKeys.length
    ? await db.from('work_hosts').select('api_key_id').in('api_key_id', workerKeys.map((k) => k.id)).is('revoked_at', null)
    : { data: [], error: null }
  const used = new Set(((inUse.data ?? []) as Array<{ api_key_id: string }>).map((h) => h.api_key_id))
  const idleKeys = inUse.error
    ? []
    : workerKeys.filter((k) => !used.has(k.id)).map((k) => ({ id: k.id, prefix: k.key_prefix, label: k.label, createdAt: k.created_at, lastSeenAt: k.last_seen_at, expiresAt: k.expires_at }))
  // The Cursor account each machine spends (ADR 0048 amendment 2026-10-28), read on its own: missing columns read as none.
  const accounts = new Map<string, { cursor_account: string | null; cursor_login: unknown; account_routing?: unknown }>()
  if (hosts.size) {
    // ADR 0109: the routing settings of machines with several Cursor accounts (read without them before the migration).
    const { data, error } = await selectWithFallback<unknown[]>((cols) => db.from('work_hosts').select(cols).in('id', [...hosts.keys()]), 'id, cursor_account, cursor_login, account_routing', 'id, cursor_account, cursor_login')
    if (!error) for (const r of (data ?? []) as Array<{ id: string; cursor_account: string | null; cursor_login: unknown; account_routing?: unknown }>) accounts.set(r.id, r)
  }

  const laneIds = lanes.map((l) => l.id)
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString()
  const queue: Array<{ lane_id: string; report_id: string; position: number; source: string; created_at: string; moved_from_lane?: string | null; moved_reason?: string | null }> = []
  const queueCols = 'lane_id, report_id, position, source, created_at'
  // moved_from_lane / moved_reason: migration 20261204720000; read without them before it.
  let movedCols = true
  const claims: ClaimRow[] = []
  for (const part of chunks(laneIds)) {
    const readQueue = (cols: string) => db.from('work_queue').select(cols).in('lane_id', part).order('position', { ascending: true }).order('created_at', { ascending: true })
    const [firstRead, cl] = await Promise.all([
      readQueue(movedCols ? `${queueCols}, moved_from_lane, moved_reason` : queueCols),
      db.from('work_claims').select(CLAIM_COLUMNS).in('lane_id', part).gte('claimed_at', since).order('claimed_at', { ascending: false }).limit(500),
    ])
    let q = firstRead
    if (movedCols && ['42703', 'PGRST204'].includes((q.error as { code?: string } | null)?.code ?? '')) {
      movedCols = false
      q = await readQueue(queueCols)
    }
    if (q.error || cl.error) return err(c, 'DB_ERROR', 'Could not read the queues.', 500)
    queue.push(...((q.data ?? []) as unknown as typeof queue))
    claims.push(...((cl.data ?? []) as ClaimRow[]))
  }
  const reportIds = [...new Set([...queue.map((q) => q.report_id), ...claims.map((x) => x.report_id).filter((x): x is string => !!x)])]
  const queueRowIds = [...new Set(claims.map((x) => x.merge_queue_id).filter((x): x is string => !!x))]
  const prs = new Map<string, { repo: string; pr_number: number }>()
  for (const part of chunks(queueRowIds)) {
    const { data } = await db.from('fix_merge_queue').select('id, repo, pr_number').in('id', part)
    for (const r of (data ?? []) as Array<{ id: string; repo: string; pr_number: number }>) prs.set(r.id, r)
  }
  const reports = new Map<string, { summary: string | null; severity: string | null; status: string }>()
  for (const part of chunks(reportIds)) {
    const { data } = await db.from('reports').select('id, summary, severity, status').in('id', part)
    for (const r of (data ?? []) as Array<{ id: string; summary: string | null; severity: string | null; status: string }>) reports.set(r.id, r)
  }
  // A closed report still in a queue (the next queue write or claim drops it) is not shown or counted.
  const waiting = queue.filter((q) => !CLOSED_STATUSES.has(reports.get(q.report_id)?.status ?? ''))
  const openPrs = await openFixPrs(db, waiting.map((q) => q.report_id))
  const laneNames = new Map(lanes.map((l) => [l.id, l.name]))
  // Who may change each lane's settings (the machine's owner, or an app owner/admin): the console disables the rest.
  const roles = await deps.accessMany(c, db, userId, [...new Set(lanes.map((l) => l.project_id))])
  const { data: projectRows } = await db.from('projects').select('id, name').in('id', projectIds)
  const names = new Map(((projectRows ?? []) as Array<{ id: string; name: string }>).map((p) => [p.id, p.name]))
  const title = (id: string) => reports.get(id)?.summary ?? `Report ${id.slice(0, 8)}`
  const claimTitle = (x: ClaimRow) => {
    if (x.kind === 'conflict') {
      const pr = x.merge_queue_id ? prs.get(x.merge_queue_id) : undefined
      return pr ? `Merge conflict on ${pr.repo}#${pr.pr_number}` : 'Merge conflict'
    }
    if (x.kind === 'audit') return 'Code-read audit pass'
    if (x.kind === 'fresh_eyes') return 'First visit test'
    if (x.kind === 'capture') return 'Screens capture'
    if (x.kind === 'upkeep') return 'Upkeep job'
    return title(x.report_id ?? '')
  }
  // Why no agent may open an app's repo (noAgentReason): its lanes' fixes wait, and the console says why.
  const agentStops = new Map(
    await Promise.all([...new Set(lanes.map((l) => l.project_id))].map(async (id) => {
      const reason = await noAgentReason(db, id)
      return [id, reason === null ? NO_AGENT_UNREADABLE : reason || null] as const
    })),
  )
  const isActive = (x: ClaimRow) => x.status === 'active' && Date.parse(x.lease_until) > now.getTime()
  const keyEnds = await readKeyEnds(db, [...hosts.values()].filter((h) => !h.revoked_at).map((h) => h.api_key_id))
  const flags = await flagsFor(
    db,
    userId,
    projectIds,
    {
      hosts: [...hosts.values()].map((h) => flagHost(h, keyEnds)),
      lanes: lanes.map((l) => ({ id: l.id, hostId: l.host_id, projectId: l.project_id, name: l.name, config: laneConfigFromRow(l), status: l.status ?? {}, queued: waiting.filter((q) => q.lane_id === l.id).length })),
      claims: claims.map(flagClaim),
    },
    now,
  )

  return c.json({
    ok: true,
    data: {
      generatedAt: now.toISOString(),
      projects: projectIds.map((id) => ({ id, name: names.get(id) ?? id.slice(0, 8) })),
      // Worst first; the same list the sidebar badge, Home and the CLI read (work-flags.ts).
      flags,
      // Revoke one with DELETE /v1/admin/mcp/account-keys/:id (its owner only, audited).
      idleKeys,
      hosts: [...hosts.values()].map((h) => ({
        id: h.id,
        hostname: h.hostname,
        platform: h.platform,
        version: h.mushi_version,
        online: !h.revoked_at && hostOnline(h.last_heartbeat_at, now),
        lastHeartbeatAt: h.last_heartbeat_at,
        status: h.status ?? {},
        guards: hostGuardsFrom(h.guards),
        revoked: !!h.revoked_at,
        // When its worker key stops working; null = no end date, or not known.
        keyExpiresAt: keyEnds.get(h.api_key_id)?.expiresAt ?? null,
        mine: h.owner_user_id === userId,
        // The account masked for everyone, the owner too (2026-12-05: the page printed it in full in one spot and
        // masked it in another). In full only in the owner's switch dialog (GET …/cursor-login); the link never here.
        cursorAccount: accounts.get(h.id)?.cursor_account ? maskEmail(accounts.get(h.id)!.cursor_account!) : null,
        cursorLogin: cursorLoginView(parseStoredCursorLogin(accounts.get(h.id)?.cursor_login), now, { owner: false, withUrl: false }),
        canSwitchAccount: Array.isArray((h.status ?? {}).can) && ((h.status ?? {}).can as unknown[]).includes('cursor_login'),
        // Its CLI runs the agent each app asks for (ADR 0080); an older one runs its default for every app.
        canLaneAgent: Array.isArray((h.status ?? {}).can) && ((h.status ?? {}).can as unknown[]).includes('lane_agent'),
        // Its CLI fixes several reports in one pull request (ADR 0111).
        canFixTogether: Array.isArray(h.takes) && h.takes.includes(FIX_TOGETHER_TAKE),
        // Who pays (ADR 0109): the order, caps and stops its owner set; the meters are in status.accounts.
        accountRouting: accountRoutingFrom(accounts.get(h.id)?.account_routing ?? null),
        // Code work without a sandbox (release 8): the owner's audited decision; null = not decided.
        unsandboxed: h.unsandboxed_decision === 'allowed' || h.unsandboxed_decision === 'refused'
          ? { decision: h.unsandboxed_decision, reason: h.unsandboxed_reason ?? null, decidedAt: h.unsandboxed_decided_at ?? null }
          : null,
      })),
      lanes: lanes
        .map((l) => {
          const mineClaims = claims.filter((x) => x.lane_id === l.id)
          const finished = mineClaims.filter((x) => x.status !== 'active')
          return {
            id: l.id,
            hostId: l.host_id,
            projectId: l.project_id,
            projectName: names.get(l.project_id) ?? l.project_id.slice(0, 8),
            name: l.name,
            config: laneConfigFromRow(l),
            reviewModel: l.review_model,
            minSeverity: l.min_severity,
            agent: laneAgentOf(l),
            agentStop: agentStops.get(l.project_id) ?? null,
            canChange: mayQueueOnAppLanes(roles.get(l.project_id) ?? { allowed: false, role: null }) && mayControlLane(userId, hosts.get(l.host_id)?.owner_user_id, roles.get(l.project_id)?.role ?? null),
            repo: l.repo,
            status: l.status ?? {},
            lastSeenAt: l.last_seen_at,
            active: mineClaims.filter(isActive).map((x) => ({ claimId: x.id, kind: x.kind, reportId: x.report_id, title: claimTitle(x), since: x.claimed_at, leaseUntil: x.lease_until, fromQueue: x.from_queue })),
            queue: waiting
              .filter((q) => q.lane_id === l.id)
              .map((q) => ({ reportId: q.report_id, title: title(q.report_id), severity: reports.get(q.report_id)?.severity ?? null, status: reports.get(q.report_id)?.status ?? null, source: q.source, position: q.position, openPr: openPrs.get(q.report_id) ?? null, movedFrom: q.moved_from_lane ? { lane: laneNames.get(q.moved_from_lane) ?? null, reason: q.moved_reason ?? null } : null })),
            recent: finished.slice(0, 20).map((x) => ({
              claimId: x.id,
              kind: x.kind,
              reportId: x.report_id,
              title: claimTitle(x),
              outcome: x.outcome,
              failureKind: x.failure_kind,
              prUrl: x.pr_url,
              detail: x.detail,
              claimedAt: x.claimed_at,
              finishedAt: x.finished_at,
              autoRequeued: x.auto_requeued,
            })),
            counts7d: {
              runs: finished.length,
              prs: finished.filter((x) => x.outcome === 'pr_opened').length,
              merges: finished.filter((x) => x.outcome === 'pushed' && x.kind !== 'upkeep').length,
              filed: finished.filter((x) => x.outcome === 'filed').length,
              noChange: finished.filter((x) => x.outcome === 'no_change' || x.outcome === 'verdict' || x.outcome === 'refused').length,
              gone: finished.filter((x) => x.outcome === 'gone').length,
              timeouts: finished.filter((x) => x.outcome === 'timeout').length,
              errors: finished.filter((x) => x.outcome === 'failed' || x.outcome === 'lease_expired').length,
              infra: finished.filter((x) => x.failure_kind === 'infra').length,
            },
          }
        })
        .sort((a, b) => a.projectName.localeCompare(b.projectName) || a.name.localeCompare(b.name)),
    },
  })
}

/** A lane the console caller may queue reports on: a non-viewer member of its app. */
async function writableLane(c: Ctx, deps: WorkRouteDeps, db: Db, laneId: string, action: string): Promise<LaneRow | Refusal> {
  const got = await laneWithRole(c, deps, db, laneId, action)
  return got instanceof Refusal ? got : got.lane
}

async function laneWithRole(c: Ctx, deps: WorkRouteDeps, db: Db, laneId: string, action: string): Promise<{ lane: LaneRow; role: Role } | Refusal> {
  if (!UUID_RE.test(laneId)) return new Refusal(err(c, 'VALIDATION_ERROR', 'lane id must be a uuid.', 400))
  const { data, error } = await readLanesWithAgent((cols) => db.from('work_lanes').select(cols).eq('id', laneId).maybeSingle())
  if (error) return new Refusal(err(c, 'DB_ERROR', 'Could not read the lane.', 500))
  if (!data) return new Refusal(err(c, 'NOT_FOUND', 'Lane not found.', 404))
  const lane = data as LaneRow
  const access = await deps.access(c, db, c.get('userId') as string, lane.project_id)
  if (!access.allowed) return new Refusal(err(c, 'NOT_FOUND', 'Lane not found.', 404))
  if (!mayQueueOnAppLanes(access)) return new Refusal(err(c, 'FORBIDDEN', `Viewers have read-only access, so they cannot ${action}.`, 403))
  return { lane, role: access.role }
}

/**
 * Who may change how a lane runs (its model, agent, review model, mode,
 * Takes, concurrency, pause, stop date, drain): the person whose machine
 * runs it, or an owner or admin of the lane's app. A lane runs on one
 * person's machine and accounts; other members queue reports for it.
 */
function mayControlLane(userId: string, hostOwnerId: string | null | undefined, role: Role): boolean {
  return (hostOwnerId != null && hostOwnerId === userId) || role === 'owner' || role === 'admin'
}

const LANE_CONTROL_REFUSAL = 'Only the person whose machine runs this lane, or an owner or admin of the app, can change its settings. You can still queue reports for it.'

async function patchLane(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now()
  const parsed = parseLaneSettings(await c.req.json().catch(() => null))
  if (!parsed.ok) return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  const got = await laneWithRole(c, deps, db, c.req.param('id') ?? '', 'change a lane')
  if (got instanceof Refusal) return got.response
  const { lane, role } = got
  const userId = c.get('userId') as string
  const { data: hostRow, error: hostErr } = await db.from('work_hosts').select('id, owner_user_id, hostname, status, revoked_at, unsandboxed_decision').eq('id', lane.host_id).maybeSingle()
  if (hostErr) return err(c, 'DB_ERROR', 'Could not read the machine this lane runs on.', 500)
  const host = hostRow as Pick<HostRow, 'id' | 'owner_user_id' | 'hostname' | 'status' | 'revoked_at' | 'unsandboxed_decision'> | null
  if (!mayControlLane(userId, host?.owner_user_id, role)) return err(c, 'FORBIDDEN', LANE_CONTROL_REFUSAL, 403)
  // A lane may start taking code work only on a machine that may run code (hostMayRunCode).
  // The safe direction (pause, Captures only) is always allowed.
  const after = { ...lane, ...parsed.value }
  if (!hostMayRunCode(host?.status, host?.unsandboxed_decision) && laneTakesCodeWork(after, now) && !laneTakesCodeWork(lane, now)) {
    return err(c, 'SANDBOX_REQUIRED', sandboxRequiredRefusal(host?.hostname, host?.status), 409)
  }
  // Audit first (ADR 0090): no row, no change.
  const refused = await requireAudit(c as never, db as never, {
    projectId: lane.project_id,
    actorId: userId,
    action: 'settings.updated',
    resourceType: 'work_lane',
    resourceId: lane.id,
    metadata: { lane: lane.name, host: host?.hostname ?? null, own_machine: host?.owner_user_id === userId, ...parsed.value },
  })
  if (refused) return refused
  const failed = (why: string) =>
    deps.logAudit(db, lane.project_id, userId, 'settings.updated', 'work_lane', lane.id, { lane: lane.name, outcome: 'failed', why }).catch(() => {})
  const { data, error } = await db
    .from('work_lanes')
    .update({ ...parsed.value, updated_by: userId, updated_at: now.toISOString() })
    .eq('id', lane.id)
    .select(LANE_COLUMNS)
    .single()
  // 42703 from Postgres, PGRST204 from PostgREST's schema cache: the column is not there yet.
  if (['42703', 'PGRST204'].includes((error as { code?: string } | null)?.code ?? '') && 'agent' in parsed.value) {
    await failed('not_ready')
    return err(c, 'NOT_READY', 'Choosing the coding agent per app needs a database update that is not applied yet. Try again after the next release.', 503)
  }
  // 23514: the min_severity check from before migration 20261204430000 refuses "queue_only",
  // and before 20261204720000 "captures_only".
  if ((error as { code?: string } | null)?.code === '23514' && (takesQueueOnly(parsed.value.min_severity) || takesCapturesOnly(parsed.value.min_severity))) {
    const name = takesQueueOnly(parsed.value.min_severity) ? 'Queue only' : 'Captures only'
    await failed('not_ready')
    return err(c, 'NOT_READY', `"${name}" needs a database update that is not applied yet. Try again after the next release.`, 503)
  }
  if (error || !data) {
    await failed('db_error')
    return err(c, 'DB_ERROR', 'The lane could not be changed.', 500)
  }
  return c.json({ ok: true, data: { id: lane.id, config: laneConfigFromRow(data as LaneRow), reviewModel: (data as LaneRow).review_model, minSeverity: (data as LaneRow).min_severity, agent: laneAgentOf('agent' in parsed.value ? parsed.value : lane) } })
}

type QueueRow = { report_id: string; position: number; source: string; added_by: string | null; created_at: string }

/**
 * The lane's queue in order, after dropping what can no longer run: a report
 * that was fixed, verified, dismissed, deleted or moved to another app. Every
 * queue write starts here, so a closed report never counts against QUEUE_MAX
 * (glot.it held 50 of them on 2026-11-16, and the console showed "full").
 */
async function waitingQueue(db: Db, lane: LaneRow): Promise<QueueRow[] | { error: string }> {
  const { data, error } = await db
    .from('work_queue')
    .select('report_id, position, source, added_by, created_at')
    .eq('lane_id', lane.id)
    .order('position', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) return { error: error.message }
  const rows = (data ?? []) as QueueRow[]
  const open = new Set<string>()
  for (const part of chunks(rows.map((r) => r.report_id))) {
    const { data: reps, error: repErr } = await db.from('reports').select('id, project_id, status').in('id', part)
    if (repErr) return { error: repErr.message }
    for (const r of (reps ?? []) as Array<{ id: string; project_id: string; status: string }>) {
      if (r.project_id === lane.project_id && !CLOSED_STATUSES.has(r.status)) open.add(r.id)
    }
  }
  const stale = rows.filter((r) => !open.has(r.report_id)).map((r) => r.report_id)
  for (const part of chunks(stale)) await db.from('work_queue').delete().eq('lane_id', lane.id).in('report_id', part)
  return rows.filter((r) => open.has(r.report_id))
}

/**
 * The open fix PR each report waits behind: a queued report is held while it
 * has one (claimCandidates, hasLiveAttempt), and the queue row says so
 * (2026-12-04: a report with open PR #1365 sat queued with no reason shown).
 * A failed read shows no reason rather than failing the page.
 */
async function openFixPrs(db: Db, reportIds: readonly string[]): Promise<Map<string, { number: number | null; url: string }>> {
  const out = new Map<string, { number: number | null; url: string }>()
  for (const part of chunks([...new Set(reportIds)])) {
    const { data, error } = await db.from('fix_attempts').select('report_id, pr_number, pr_url, pr_state').in('report_id', part).not('pr_url', 'is', null).is('merged_at', null)
    if (error) continue
    for (const a of (data ?? []) as Array<{ report_id: string; pr_number: number | null; pr_url: string; pr_state: string | null }>) {
      if ((a.pr_state === 'open' || a.pr_state === 'draft' || !a.pr_state) && !out.has(a.report_id)) out.set(a.report_id, { number: a.pr_number ?? null, url: a.pr_url })
    }
  }
  return out
}

async function queueAnswer(c: Ctx, db: Db, laneId: string, extra: Record<string, unknown> = {}): Promise<Response> {
  const { data: rows } = await db.from('work_queue').select('report_id, position').eq('lane_id', laneId).order('position', { ascending: true }).order('created_at', { ascending: true })
  return c.json({ ok: true, data: { laneId, reportIds: ((rows ?? []) as Array<{ report_id: string }>).map((r) => r.report_id), ...extra } })
}

function queueRowsFor(lane: LaneRow, rows: ReadonlyArray<{ report_id: string; position: number; source?: string; added_by?: string | null }>, userId: string) {
  return rows.map((r) => ({ lane_id: lane.id, project_id: lane.project_id, report_id: r.report_id, position: r.position, source: r.source ?? 'console', added_by: r.added_by ?? userId }))
}

async function putQueue(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now()
  const body = (await c.req.json().catch(() => ({}))) as { reportIds?: unknown; append?: unknown; front?: unknown }
  const front = body.front === true
  const adding = front || body.append === true
  const reportIds = Array.isArray(body.reportIds) ? [...new Set(body.reportIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : null
  if (!reportIds) return err(c, 'VALIDATION_ERROR', 'Send the reports as a list of report ids.', 400)
  if (adding && reportIds.length === 0) return err(c, 'VALIDATION_ERROR', 'Pick at least one report to add.', 400)
  const max = adding ? QUEUE_REQUEST_MAX : QUEUE_MAX
  if (reportIds.length > max) return err(c, 'VALIDATION_ERROR', `Send at most ${max} reports at a time (you sent ${reportIds.length}).`, 400)
  const lane = await writableLane(c, deps, db, c.req.param('id') ?? '', 'change a queue')
  if (lane instanceof Refusal) return lane.response
  if (reportIds.length && !QUEUE_MODES.includes(lane.mode)) {
    return err(c, 'LANE_MODE', `This lane is in ${lane.mode} mode and takes no reports from a queue. Switch its mode, or send the reports to a fix lane.`, 409)
  }
  if (reportIds.length && takesCapturesOnly(lane.min_severity)) return err(c, 'LANE_MODE', CAPTURES_ONLY_QUEUE_REFUSAL, 409)
  const userId = c.get('userId') as string
  let ids = reportIds
  let skippedClosed = 0
  if (reportIds.length) {
    const { data, error } = await db.from('reports').select('id, project_id, status').in('id', reportIds)
    if (error) return err(c, 'DB_ERROR', 'Could not read the reports. Try again.', 500)
    const rows = (data ?? []) as Array<{ id: string; project_id: string; status: string }>
    const inApp = new Map(rows.filter((r) => r.project_id === lane.project_id).map((r) => [r.id, r.status]))
    const foreign = reportIds.filter((id) => !inApp.has(id))
    if (foreign.length) return err(c, 'VALIDATION_ERROR', `${foreign.length === 1 ? 'One of these reports is' : `${foreign.length} of these reports are`} not in this lane's app. Send them to a lane of their own app.`, 422)
    // A closed report would leave the queue on the next write: skip it and say so.
    ids = reportIds.filter((id) => !CLOSED_STATUSES.has(inApp.get(id) ?? ''))
    skippedClosed = reportIds.length - ids.length
    // A drift finding whose saved removals wait for a person on Security never goes to a worker (drift-confirm.ts).
    const waiting = await driftConfirmBlocks(db as never, ids)
    if (waiting.size) return err(c, 'DRIFT_CONFIRM_FIRST', [...waiting.values()][0]!, 409)
    if ((await upkeepReports(db as never, ids)).size) return err(c, 'UPKEEP_FIX', UPKEEP_NO_CHANGES, 409)
    if (adding && ids.length === 0) return err(c, 'ALREADY_CLOSED', reportIds.length === 1 ? 'That report is already fixed or dismissed, so there is nothing to queue.' : 'These reports are all fixed or dismissed already, so there is nothing to queue.', 409)
  }
  const current = await waitingQueue(db, lane)
  if ('error' in current) return err(c, 'DB_ERROR', 'Could not read the queue. Try again.', 500)

  // Audit first (ADR 0090): a queue write changes what a machine runs next. No row, no change.
  const queueAudit = (metadata: Record<string, unknown>) =>
    requireAudit(c as never, db as never, { projectId: lane.project_id, actorId: userId, action: 'settings.updated', resourceType: 'work_queue', resourceId: lane.id, metadata: { lane: lane.name, ...metadata } })
  if (adding) {
    const have = new Set(current.map((r) => r.report_id))
    const added = ids.filter((id) => !have.has(id)).length
    if (current.length + added > QUEUE_MAX) {
      return err(c, 'QUEUE_FULL', `This lane already has ${current.length} reports waiting and holds at most ${QUEUE_MAX}. Remove some from its queue, or send these to another lane.`, 409)
    }
    const refused = await queueAudit({ append: !front, front, reports: ids.length })
    if (refused) return refused
    if (front) {
      // Before everything, in the order given. A report already queued moves up too:
      // "fix this next" must never be a silent no-op.
      const start = (current[0]?.position ?? 0) - ids.length
      const prior = new Map(current.map((r) => [r.report_id, r]))
      const rows = ids.map((id, i) => ({ report_id: id, position: start + i, source: prior.get(id)?.source, added_by: prior.get(id)?.added_by }))
      const { error } = await db.from('work_queue').upsert(queueRowsFor(lane, rows, userId), { onConflict: 'lane_id,report_id' })
      if (error) return err(c, 'DB_ERROR', 'The reports could not be queued. Try again.', 500)
    } else {
      const ref: QueueLane = { id: lane.id, projectId: lane.project_id, hostId: lane.host_id }
      const q = await enqueueReports(db, ref, ids, { source: 'console', addedBy: userId, now })
      if ('error' in q) return err(c, 'DB_ERROR', 'The reports could not be queued. Try again.', 500)
    }
    // Queued all the same (the PR may close unmerged), but the answer says which wait behind an open PR.
    const heldOpenPr = (await openFixPrs(db, ids)).size
    return queueAnswer(c, db, lane.id, { added, moved: ids.length - added, skippedClosed, heldOpenPr })
  }

  // Replace: the list is the queue, in this order.
  const drop = current.map((r) => r.report_id).filter((id) => !ids.includes(id))
  const refused = await queueAudit({ append: false, reports: ids.length, removed: drop.length })
  if (refused) return refused
  for (const part of chunks(drop)) await db.from('work_queue').delete().eq('lane_id', lane.id).in('report_id', part)
  if (ids.length) {
    const { error: upErr } = await db.from('work_queue').upsert(queueRowsFor(lane, ids.map((report_id, position) => ({ report_id, position, source: 'console' })), userId), { onConflict: 'lane_id,report_id' })
    if (upErr) return err(c, 'DB_ERROR', 'The queue could not be saved. Try again.', 500)
  }
  return queueAnswer(c, db, lane.id, { skippedClosed })
}

/**
 * One report: to the top, up or down one, to the bottom, or out of the queue.
 * It writes one or two rows, never the whole list, so a long queue moves as
 * easily as a short one (it used to resend every id and fail past 50).
 */
/** Why a queue was moved (work_queue.moved_reason, migration 20261204720000). */
type MovedReason = 'machine_revoked' | 'captures_only' | 'by_hand'

/**
 * Move every report waiting on one lane to the end of another lane of the
 * same app (2026-12-04): a revoked machine's lane or a "Captures only" lane
 * never runs its queue, and its reports could only be re-added by id. The
 * target must be on a machine that may run code (hostMayRunCode). One audit
 * row, written first; each moved row keeps where it came from and why, so the
 * target lane's queue row says so. The source keeps its rows until the target has them.
 */
async function moveAllQueue(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now()
  const body = (await c.req.json().catch(() => ({}))) as { toLaneId?: unknown }
  const from = await writableLane(c, deps, db, c.req.param('id') ?? '', 'move a queue')
  if (from instanceof Refusal) return from.response
  const to = await writableLane(c, deps, db, typeof body.toLaneId === 'string' ? body.toLaneId : '', 'move a queue')
  if (to instanceof Refusal) return to.response
  if (to.id === from.id) return err(c, 'VALIDATION_ERROR', 'Pick another lane to move them to.', 400)
  if (to.project_id !== from.project_id) return err(c, 'VALIDATION_ERROR', 'Move them to a lane of the same app.', 422)
  if (!QUEUE_MODES.includes(to.mode)) return err(c, 'LANE_MODE', `That lane is in ${to.mode} mode and takes no reports from a queue.`, 409)
  if (takesCapturesOnly(to.min_severity)) return err(c, 'LANE_MODE', CAPTURES_ONLY_QUEUE_REFUSAL, 409)
  const { data: hostRows, error: hostErr } = await db.from('work_hosts').select('id, hostname, revoked_at, status, unsandboxed_decision').in('id', [...new Set([from.host_id, to.host_id])])
  if (hostErr) return err(c, 'DB_ERROR', 'Could not read the machines. Try again.', 500)
  const machines = (hostRows ?? []) as Array<{ id: string; hostname: string | null; revoked_at: string | null; status: unknown; unsandboxed_decision?: string | null }>
  const revoked = new Set(machines.filter((h) => h.revoked_at).map((h) => h.id))
  if (revoked.has(to.host_id)) return err(c, 'HOST_REVOKED', 'That lane is on a revoked machine, so it would never run them. Pick a lane on a working machine.', 409)
  // Fix work only goes to a machine that may run code (hostMayRunCode).
  const toHost = machines.find((h) => h.id === to.host_id)
  if (!hostMayRunCode(toHost?.status, toHost?.unsandboxed_decision)) return err(c, 'SANDBOX_REQUIRED', sandboxRequiredRefusal(toHost?.hostname, toHost?.status), 409)
  const reason: MovedReason = revoked.has(from.host_id) ? 'machine_revoked' : takesCapturesOnly(from.min_severity) ? 'captures_only' : 'by_hand'
  const moving = await waitingQueue(db, from)
  if ('error' in moving) return err(c, 'DB_ERROR', 'Could not read the queue. Try again.', 500)
  if (moving.length === 0) return c.json({ ok: true, data: { from: from.id, to: to.id, moved: 0, alreadyThere: 0, reason } })
  const target = await waitingQueue(db, to)
  if ('error' in target) return err(c, 'DB_ERROR', 'Could not read the other queue. Try again.', 500)
  const have = new Set(target.map((r) => r.report_id))
  const fresh = moving.filter((r) => !have.has(r.report_id))
  if (target.length + fresh.length > QUEUE_MAX) {
    return err(c, 'QUEUE_FULL', `${to.name} already has ${target.length} reports waiting and holds at most ${QUEUE_MAX}. Make room there first.`, 409)
  }
  const userId = c.get('userId') as string
  // Audit first (ADR 0090): no row, no move.
  const refused = await requireAudit(c as never, db as never, {
    projectId: from.project_id,
    actorId: userId,
    action: 'settings.updated',
    resourceType: 'work_queue',
    resourceId: from.id,
    metadata: { action: 'move_all', from: from.name, to: to.name, toLaneId: to.id, reports: moving.length, reason },
  })
  if (refused) return refused
  const base = queuePosition(now)
  const rows = fresh.map((r, i) => ({ lane_id: to.id, project_id: to.project_id, report_id: r.report_id, position: base + i, source: 'moved', added_by: userId, moved_from_lane: from.id, moved_reason: reason }))
  if (rows.length) {
    let { error } = await db.from('work_queue').upsert(rows, { onConflict: 'lane_id,report_id', ignoreDuplicates: true })
    // Before migration 20261204720000: no moved columns and no 'moved' source. Move them all the same.
    if (error && ['42703', 'PGRST204', '23514'].includes(error.code ?? '')) {
      ;({ error } = await db.from('work_queue').upsert(rows.map(({ moved_from_lane: _f, moved_reason: _r, ...r }) => ({ ...r, source: 'console' })), { onConflict: 'lane_id,report_id', ignoreDuplicates: true }))
    }
    if (error) return err(c, 'DB_ERROR', 'The reports could not be moved. Nothing changed.', 500)
  }
  for (const part of chunks(moving.map((r) => r.report_id))) {
    const { error } = await db.from('work_queue').delete().eq('lane_id', from.id).in('report_id', part)
    if (error) return err(c, 'DB_ERROR', `They are queued on ${to.name}, but still listed on ${from.name} too. Remove them there.`, 500)
  }
  return c.json({ ok: true, data: { from: from.id, to: to.id, moved: moving.length, alreadyThere: moving.length - fresh.length, reason } })
}

async function moveQueue(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const body = (await c.req.json().catch(() => ({}))) as { reportId?: unknown; to?: unknown }
  const reportId = typeof body.reportId === 'string' && UUID_RE.test(body.reportId) ? body.reportId : null
  const to = (QUEUE_MOVES as readonly string[]).includes(body.to as string) ? (body.to as QueueMove) : null
  if (!reportId || !to) return err(c, 'VALIDATION_ERROR', `Name one report and where it goes: ${QUEUE_MOVES.join(', ')}.`, 400)
  const lane = await writableLane(c, deps, db, c.req.param('id') ?? '', 'change a queue')
  if (lane instanceof Refusal) return lane.response
  const userId = c.get('userId') as string
  let rows = await waitingQueue(db, lane)
  if ('error' in rows) return err(c, 'DB_ERROR', 'Could not read the queue. Try again.', 500)
  const i = rows.findIndex((r) => r.report_id === reportId)
  if (i < 0) return err(c, 'NOT_QUEUED', 'That report is no longer in this queue: the lane took it, it was closed, or someone removed it.', 404)

  const setPosition = (id: string, position: number) => db.from('work_queue').update({ position }).eq('lane_id', lane.id).eq('report_id', id)
  if (to === 'remove') {
    const { error } = await db.from('work_queue').delete().eq('lane_id', lane.id).eq('report_id', reportId)
    if (error) return err(c, 'DB_ERROR', 'The report could not be removed. Try again.', 500)
  } else {
    const j = to === 'top' ? 0 : to === 'bottom' ? rows.length - 1 : to === 'up' ? i - 1 : i + 1
    if (j >= 0 && j < rows.length && j !== i) {
      // Equal positions order by time, so a swap or an end move could land in the
      // wrong place: number the queue 0..n-1 once first (the order stays the same).
      if (new Set(rows.map((r) => r.position)).size !== rows.length) {
        const renumbered = rows.map((r, k) => ({ ...r, position: k }))
        const { error } = await db.from('work_queue').upsert(queueRowsFor(lane, renumbered, userId), { onConflict: 'lane_id,report_id' })
        if (error) return err(c, 'DB_ERROR', 'The queue could not be saved. Try again.', 500)
        rows = renumbered
      }
      const self = rows[i]!
      const other = rows[j]!
      const writes =
        to === 'top' ? [setPosition(self.report_id, rows[0]!.position - 1)]
        : to === 'bottom' ? [setPosition(self.report_id, rows[rows.length - 1]!.position + 1)]
        : [setPosition(self.report_id, other.position), setPosition(other.report_id, self.position)]
      const results = await Promise.all(writes)
      if (results.some((r) => r.error)) return err(c, 'DB_ERROR', 'The queue could not be saved. Try again.', 500)
    }
  }
  await deps.logAudit(db, lane.project_id, userId, 'settings.updated', 'work_queue', lane.id, { lane: lane.name, move: to, report: reportId }).catch(() => {})
  return queueAnswer(c, db, lane.id)
}

/** A host the console caller owns. */
async function ownedHost(c: Ctx, db: Db, hostId: string): Promise<HostRow | Refusal> {
  if (!UUID_RE.test(hostId)) return new Refusal(err(c, 'VALIDATION_ERROR', 'host id must be a uuid.', 400))
  const { data, error } = await db.from('work_hosts').select(HOST_COLUMNS).eq('id', hostId).maybeSingle()
  if (error) return new Refusal(err(c, 'DB_ERROR', 'Could not read the worker.', 500))
  if (!data || (data as HostRow).owner_user_id !== (c.get('userId') as string)) return new Refusal(err(c, 'NOT_FOUND', 'Worker not found (only its owner changes it).', 404))
  return data as HostRow
}

async function patchHost(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const parsed = parseHostGuards(await c.req.json().catch(() => null), { partial: true })
  if (!parsed.ok) return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  const host = await ownedHost(c, db, c.req.param('id') ?? '')
  if (host instanceof Refusal) return host.response
  const guards = { ...hostGuardsFrom(host.guards), ...parsed.value }
  const { error } = await db.from('work_hosts').update({ guards, updated_at: deps.now().toISOString() }).eq('id', host.id)
  if (error) return err(c, 'DB_ERROR', 'The worker could not be changed.', 500)
  return c.json({ ok: true, data: { id: host.id, guards } })
}

/** Longest reason kept for an unsandboxed-code decision (the column's check allows 500). */
const UNSANDBOXED_REASON_MAX = 500

/**
 * "Allow code work without a sandbox" (release 8, N25): a machine whose worker config says
 * "sandbox": "off" runs coding agents that can read every file and key on it, so it takes code
 * work only after its owner allows that here, with a reason. Only the machine's owner decides,
 * and only while they are an owner or admin of every app its key serves (a member's own machine
 * still runs other people's apps' code). The audit rows (one per app, ADR 0090) are written first:
 * no row, no change. Refusing (allow: false) is recorded the same way and ends the console prompt.
 */
async function setHostUnsandboxed(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const body = (await c.req.json().catch(() => null)) as { allow?: unknown; reason?: unknown } | null
  if (typeof body?.allow !== 'boolean') return err(c, 'VALIDATION_ERROR', 'Send allow: true to allow code work without a sandbox, or false to keep captures only.', 400)
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!reason) return err(c, 'VALIDATION_ERROR', 'Say why, in a few words. The reason goes to the audit log.', 400)
  if (reason.length > UNSANDBOXED_REASON_MAX) return err(c, 'VALIDATION_ERROR', `Keep the reason under ${UNSANDBOXED_REASON_MAX} characters.`, 400)
  const host = await ownedHost(c, db, c.req.param('id') ?? '')
  if (host instanceof Refusal) return host.response
  if (host.revoked_at) return err(c, 'HOST_REVOKED', `${host.hostname} was revoked, so it takes nothing.`, 409)
  const { data: keyRow, error: keyErr } = await db.from('project_api_keys').select('allowed_project_ids').eq('id', host.api_key_id).maybeSingle()
  if (keyErr) return err(c, 'DB_ERROR', "Could not read the machine's key.", 500)
  const projects = ((keyRow as { allowed_project_ids?: string[] | null } | null)?.allowed_project_ids ?? []).filter((id) => UUID_RE.test(id))
  if (projects.length === 0) return err(c, 'VALIDATION_ERROR', "This machine's key serves no app, so there is nothing to allow.", 409)
  const access = await deps.accessMany(c, db, userId, projects)
  const notAdmin = projects.filter((id) => !['owner', 'admin'].includes(String(access.get(id)?.role ?? '')))
  if (notAdmin.length > 0) {
    return err(c, 'FORBIDDEN', `Only an owner or admin of every app this machine serves may decide this. You are not one for ${notAdmin.length} of its ${projects.length} apps.`, 403)
  }
  const now = deps.now().toISOString()
  const decision = body.allow ? 'allowed' : 'refused'
  const refused = await requireAudit(c as never, db as never, projects.map((projectId) => ({
    projectId,
    actorId: userId,
    action: 'settings.updated' as const,
    resourceType: 'work_host',
    resourceId: host.id,
    metadata: { setting: 'unsandboxed_code_work', decision, reason, host: host.hostname, sandbox: 'off' },
  })))
  if (refused) return refused
  const { error } = await db
    .from('work_hosts')
    .update({ unsandboxed_decision: decision, unsandboxed_reason: reason, unsandboxed_decided_by: userId, unsandboxed_decided_at: now, updated_at: now })
    .eq('id', host.id)
  if (error) return err(c, 'DB_ERROR', 'The decision could not be saved.', 500)
  return c.json({
    ok: true,
    data: {
      id: host.id,
      unsandboxed: { decision, reason, decidedAt: now },
      mayRunCode: hostMayRunCode(host.status, decision),
    },
  })
}

/** "2026-12-03 22:00 UTC": a stop date in a result line (the console shows it as written). */
const utcMinute = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`

/**
 * "Pause all lanes" / "Resume all lanes" on one machine: one request instead
 * of a toggle per lane (an owner had 19). The same rule as one lane's
 * settings: the machine's owner, or an owner/admin of each lane's app; lanes
 * of apps the caller cannot open are left alone and not named. A revoked
 * machine refuses the whole request. Resuming skips a lane whose stop date
 * passed (it would still take nothing), and a code lane on a machine that may run no
 * code (hostMayRunCode): the answer names each and why, and each lane of an app the
 * caller only views. One audit row per changed
 * lane, written first.
 */
async function setHostLanesPaused(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now()
  const userId = c.get('userId') as string
  const hostId = c.req.param('id') ?? ''
  if (!UUID_RE.test(hostId)) return err(c, 'VALIDATION_ERROR', 'host id must be a uuid.', 400)
  const body = (await c.req.json().catch(() => null)) as { paused?: unknown } | null
  if (typeof body?.paused !== 'boolean') return err(c, 'VALIDATION_ERROR', 'Send paused: true to pause every lane, or false to resume them.', 400)
  const paused = body.paused
  const { data: hostRow, error: hostErr } = await db.from('work_hosts').select(HOST_COLUMNS).eq('id', hostId).maybeSingle()
  if (hostErr) return err(c, 'DB_ERROR', 'Could not read the worker.', 500)
  const { data: laneRows, error: laneErr } = await readLanesWithAgent((cols) => db.from('work_lanes').select(cols).eq('host_id', hostId))
  if (laneErr) return err(c, 'DB_ERROR', 'Could not read the lanes.', 500)
  const host = hostRow as HostRow | null
  const lanes = ((laneRows ?? []) as LaneRow[])
  const appIds = [...new Set(lanes.map((l) => l.project_id))]
  const access = lanes.length ? await deps.accessMany(c, db, userId, appIds) : new Map()
  // A changing request reaches no app the caller only views; read those too, to name their lanes.
  const seen = lanes.length ? await asRead(() => deps.accessMany(c, db, userId, appIds)) : new Map()
  const visible = lanes.filter((l) => access.get(l.project_id)?.allowed || seen.get(l.project_id)?.allowed)
  if (!host || (host.owner_user_id !== userId && visible.length === 0)) return err(c, 'NOT_FOUND', 'Worker not found.', 404)
  if (host.revoked_at) return err(c, 'HOST_REVOKED', `${host.hostname} was revoked, so its lanes take nothing. Set the machine up again with mushi worker install.`, 409)

  type LaneNote = { id: string; name: string; projectId: string }
  const changed: LaneRow[] = []
  const unchanged: LaneNote[] = []
  const skipped: Array<LaneNote & { reason: string }> = []
  const note = (l: LaneRow): LaneNote => ({ id: l.id, name: l.name, projectId: l.project_id })
  const mayRunCode = hostMayRunCode(host.status, host.unsandboxed_decision)
  for (const l of visible) {
    const app = access.get(l.project_id)
    const role = app?.allowed ? app.role : 'viewer'
    if (role === 'viewer') skipped.push({ ...note(l), reason: 'You can only view this app. Only an owner or member of that app can change it.' })
    else if (!mayControlLane(userId, host.owner_user_id, role)) skipped.push({ ...note(l), reason: LANE_CONTROL_REFUSAL })
    else if (l.paused === paused) unchanged.push(note(l))
    else if (!paused && !mayRunCode && laneTakesCodeWork({ ...l, paused: false }, now)) skipped.push({ ...note(l), reason: sandboxRequiredRefusal(host.hostname, host.status) })
    else if (!paused && l.stop_at && Date.parse(l.stop_at) <= now.getTime()) {
      skipped.push({ ...note(l), reason: `Its stop date passed (${utcMinute(new Date(l.stop_at).toISOString())}). Clear or move the date in its settings, then resume it.` })
    } else changed.push(l)
  }
  if (changed.length > 0) {
    const refused = await requireAudit(c as never, db as never, changed.map((l) => ({
      projectId: l.project_id,
      actorId: userId,
      action: 'settings.updated' as const,
      resourceType: 'work_lane',
      resourceId: l.id,
      metadata: { lane: l.name, paused, host: host.hostname, all_lanes_of_host: true },
    })))
    if (refused) return refused
    const { error } = await db
      .from('work_lanes')
      .update({ paused, updated_by: userId, updated_at: now.toISOString() })
      .in('id', changed.map((l) => l.id))
    if (error) return err(c, 'DB_ERROR', 'The lanes could not be changed. Nothing was saved.', 500)
  }
  return c.json({
    ok: true,
    data: {
      hostId: host.id,
      hostname: host.hostname,
      paused,
      changed: changed.map(note),
      unchanged,
      skipped,
      // Resumed but still set to drain: they finish what runs and take nothing new.
      draining: paused ? [] : changed.filter((l) => l.drain).map(note),
    },
  })
}

async function deleteHost(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const now = deps.now().toISOString()
  const host = await ownedHost(c, db, c.req.param('id') ?? '')
  if (host instanceof Refusal) return host.response
  // Audit first (ADR 0090): revoking the worker revokes its key. One row per
  // app the key could reach.
  const { data: keyRow } = await db.from('project_api_keys').select('key_prefix, allowed_project_ids').eq('id', host.api_key_id).maybeSingle()
  const keyProjects = ((keyRow as { allowed_project_ids?: string[] | null } | null)?.allowed_project_ids ?? []).filter((id) => UUID_RE.test(id))
  if (keyProjects.length > 0) {
    const refused = await requireAudit(c as never, db as never, keyProjects.map((projectId) => ({
      projectId,
      actorId: c.get('userId') as string,
      action: 'api_key.revoked' as const,
      resourceType: 'project_api_key',
      resourceId: host.api_key_id,
      metadata: { source: 'worker_revoked', host: host.hostname ?? host.host_id ?? host.id, key_prefix: (keyRow as { key_prefix?: string } | null)?.key_prefix ?? null },
    })))
    if (refused) return refused
  }
  const { error } = await db.from('work_hosts').update({ revoked_at: now, updated_at: now }).eq('id', host.id)
  if (error) return err(c, 'DB_ERROR', 'The worker could not be revoked.', 500)
  // Its key goes too: it was minted for this worker, and a revoked host must
  // not come back by registering again with the same key.
  await db.from('project_api_keys').update({ is_active: false, revoked_at: now }).eq('id', host.api_key_id).eq('owner_user_id', host.owner_user_id)
  return c.json({ ok: true, data: { id: host.id, revoked: true } })
}

/**
 * Mint a worker:run account key limited to `projectIds`. Every project must be
 * one the caller can already reach as a non-viewer: a project-bound key can
 * name only its own project, an account key only projects in its own limit.
 */
async function mintWorkerKey(c: Ctx, deps: WorkRouteDeps): Promise<Response> {
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const body = (await c.req.json().catch(() => ({}))) as { projectIds?: unknown; label?: unknown; expiresInDays?: unknown }
  const projectIds = Array.isArray(body.projectIds) ? [...new Set(body.projectIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).map((x) => x.toLowerCase()))] : []
  if (projectIds.length === 0 || projectIds.length > 50) return err(c, 'VALIDATION_ERROR', 'projectIds must list 1 to 50 app ids the worker may serve.', 400)
  const days = body.expiresInDays
  if (days != null && !(WORKER_KEY_EXPIRY_DAYS as readonly unknown[]).includes(days)) {
    return err(c, 'VALIDATION_ERROR', `expiresInDays must be one of ${WORKER_KEY_EXPIRY_DAYS.join(', ')}, or left out for a key that lasts until it is revoked.`, 400)
  }
  // Auth refuses the key after this time like a revoked one (_shared/auth.ts keyRowExpired).
  const expiresAt = typeof days === 'number' ? new Date(deps.now().getTime() + days * 86_400_000).toISOString() : null
  for (const projectId of projectIds) {
    const access = await deps.access(c, db, userId, projectId)
    if (!access.allowed) return err(c, 'FORBIDDEN', `This caller cannot reach app ${projectId}, so a worker key for it cannot be made here.`, 403)
    if (access.role === 'viewer') return err(c, 'FORBIDDEN', `Viewers cannot run fixes, so a worker key for app ${projectId} cannot be made.`, 403)
  }
  const rate = await deps.claimRateLimit(db, `user:${userId}:worker_key_mint`, WORKER_KEY_MINTS_PER_HOUR, 3600)
  if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, err(c, 'RATE_LIMITED', `At most ${WORKER_KEY_MINTS_PER_HOUR} worker keys an hour.`, 429))
  const raw = typeof body.label === 'string' ? body.label.trim() : ''
  const label = `worker:${(raw.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'host').slice(0, 48)}`
  const key = `mushi_${crypto.randomUUID().replace(/-/g, '')}`
  const prefix = key.slice(0, 12)
  const keyId = crypto.randomUUID()
  // Audit first (ADR 0090): one row per app the key reaches, before it exists.
  const refused = await requireAudit(c as never, db as never, projectIds.map((projectId) => ({
    projectId,
    actorId: userId,
    action: 'api_key.created' as const,
    resourceType: 'project_api_key',
    resourceId: keyId,
    metadata: { source: 'worker_key', scopes: [...WORKER_KEY_SCOPES], key_prefix: prefix, label, projects: projectIds.length, expires_at: expiresAt },
  })))
  if (refused) return refused
  const { data, error } = await db
    .from('project_api_keys')
    .insert({
      id: keyId,
      key_hash: await hashApiKey(key),
      key_prefix: prefix,
      label,
      scopes: [...WORKER_KEY_SCOPES],
      is_active: true,
      is_org_scoped: true,
      owner_user_id: userId,
      created_by: await plaintextHolder(c, db, userId),
      allowed_project_ids: projectIds,
      // Only when chosen: a key without expiry is written as before.
      ...(expiresAt ? { expires_at: expiresAt } : {}),
    })
    .select('id')
    .single()
  if (error) {
    wlog.error('worker key mint failed', { err: error.message })
    return err(c, 'DB_ERROR', 'The worker key could not be created.', 500)
  }
  const id = (data as { id?: string } | null)?.id ?? keyId
  // Shown once; Mushi keeps only its hash.
  return c.json({ ok: true, data: { id, key, prefix, scopes: [...WORKER_KEY_SCOPES], label, projectIds, expiresAt } }, 201)
}

export function registerWorkRoutes(app: Hono<{ Variables: Variables }>, deps: WorkRouteDeps = defaultWorkRouteDeps): void {
  // The handler lives in work-heartbeat.ts, which `api` also imports (one edge invocation per heartbeat).
  registerWorkerHeartbeatRoute(app, deps)
  app.post('/v1/worker/claim', deps.workerAuth, (c) => claim(c as Ctx, deps))
  app.post('/v1/worker/claims/:id/apk', deps.workerAuth, (c) => captureApk(c as Ctx, deps))
  app.post('/v1/worker/claims/:id/renew', deps.workerAuth, (c) => renew(c as Ctx, deps))
  app.post('/v1/worker/claims/:id/done', deps.workerAuth, (c) => done(c as Ctx, deps))
  app.post('/v1/worker/claims/:id/findings', deps.workerAuth, (c) => finding(c as Ctx, deps))
  app.get('/v1/worker/claims/:id/recheck', deps.workerAuth, (c) => recheckRead(c as Ctx, deps))
  app.post('/v1/worker/claims/:id/recheck', deps.workerAuth, limitBody('ci'), (c) => recheckWrite(c as Ctx, deps))
  app.post('/v1/worker/revoke', deps.workerAuth, (c) => revokeSelf(c as Ctx, deps))

  app.get('/v1/admin/work/lanes', deps.adminOrApiKeyRead, (c) => listLanes(c as Ctx, deps))
  app.patch('/v1/admin/work/lanes/:id', deps.jwtAuth, (c) => patchLane(c as Ctx, deps))
  app.put('/v1/admin/work/lanes/:id/queue', deps.jwtAuth, (c) => putQueue(c as Ctx, deps))
  app.post('/v1/admin/work/lanes/:id/queue/move', deps.jwtAuth, (c) => moveQueue(c as Ctx, deps))
  app.post('/v1/admin/work/lanes/:id/queue/move-all', deps.jwtAuth, (c) => moveAllQueue(c as Ctx, deps))
  app.patch('/v1/admin/work/hosts/:id', deps.jwtAuth, (c) => patchHost(c as Ctx, deps))
  app.delete('/v1/admin/work/hosts/:id', deps.jwtAuth, (c) => deleteHost(c as Ctx, deps))
  app.post('/v1/admin/work/hosts/:id/lanes', deps.jwtAuth, (c) => setHostLanesPaused(c as Ctx, deps))
  app.post('/v1/admin/work/hosts/:id/unsandboxed', deps.jwtAuth, (c) => setHostUnsandboxed(c as Ctx, deps))
  app.post('/v1/admin/work/key', deps.adminOrApiKeyWrite, (c) => mintWorkerKey(c as Ctx, deps))
  // ADR 0065: `mushi work --collapse-backlog` (one-shot, reversible by its tag).
  registerCodeAuditCollapseRoutes(app as never, deps)
  registerWorkStatusRoutes(app, deps)
}
