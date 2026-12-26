import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { reportError } from './sentry.ts'

const auditLog = log.child('audit')

export type AuditAction = 'report.created' | 'report.classified' | 'report.triaged' | 'report.fixed'
  | 'api_key.created' | 'api_key.revoked' | 'api_key.scopes_changed' | 'settings.updated'
  // An MCP OAuth refresh rotated a connection's key value in place (ADR 0090, 0097).
  | 'api_key.refreshed'
  // The platform operator ran a scheduled job for every app by hand (Health, Trigger now).
  | 'cron_job.run_now'
  // A person accepted, put off or reopened security findings (Security page, ADR 0095)
  | 'security_check.decided'
  // ADR 0092: automatic safety stops and kill switches.
  | 'safety_stop.tripped' | 'safety_stop.reset' | 'safety_switch.changed' | 'safety_settings.updated'
  // ADR 0122: the widget switch on an app's sites, and an app's release ring.
  | 'safety_widget.changed' | 'release_ring.changed'
  | 'user.logged_in' | 'user.logged_out'
  | 'fix.attempted' | 'fix.reviewed' | 'fix.merge'
  // Fix selected together (ADR 0111): one row per report a combined fix took
  | 'fix.together_requested'
  // 'Answer and try again': a person answered the agent's question and retried (person-answer.ts)
  | 'fix.answered_and_retried'
  // 'Ask for changes': a person closed a fix's open PR to have it redone with their text (fix-together.ts fixRedo)
  | 'fix.changes_requested'
  // ADR 0102: the quality gate and rollback.
  | 'fix.reverted' | 'fix.quality_approved' | 'release.rolled_back' | 'quality.mode_changed' | 'release.freeze_lifted'
  // ADR 0116: "Mushi check" on every pull request: its mode changed, an owner overrode one head.
  | 'pr_check.mode_changed' | 'pr_check.overridden'
  // ADR 0129: a person retired a bug guard ("Feature removed" or another reason), or changed the guard policy.
  | 'guard.retired' | 'guard.policy_changed'
  // A person's OK for an action a key asked for (ADR 0088)
  | 'approval.approved' | 'approval.declined'
  | 'integration.synced' | 'plugin.executed'
  | 'billing.checkout_started' | 'billing.plan_changed' | 'billing.subscription_changed' | 'billing.payment_failed'
  | 'support.ticket_created' | 'support.ticket_status_changed' | 'support.ticket_cancelled'
  | 'compliance.retention.updated'
  // Written by the daily retention-sweep, one row per project per run (zero deletions included).
  | 'retention.sweep'
  // retention-sweep's default windows for llm_invocations, fix_events and unattached voice
  // transcripts; one row per project where something was removed or a delete failed.
  | 'retention.ops_logs'
  | 'compliance.dsar.created' | 'compliance.dsar.updated'
  // Console DSAR buttons (dsar-actions.ts); written before the action runs.
  | 'compliance.dsar.exported' | 'compliance.dsar.erased'
  // "Erase anyway" under a legal hold, with the typed reason.
  | 'compliance.dsar.erased_despite_hold'
  // An erased request completed by itself: its last waiting trace was deleted (erasure-audit.ts).
  | 'compliance.dsar.completed'
  // The owner was told that a hold ended; waiting erasures run 7 days later (legal-hold-finish.ts).
  | 'compliance.dsar.hold_ended_notice'
  | 'compliance.soc2.evidence_refreshed'
  // v2 inventory + gates audit actions (whitepaper §4.1, §5)
  | 'inventory.ingest' | 'inventory.reconcile' | 'inventory.gates_run'
  | 'inventory.test_gen' | 'inventory.status_changed'
  | 'inventory.proposal.edit' | 'inventory.proposal.accept' | 'inventory.proposal.discard'
  | 'inventory.settings.update'
  | 'gate_finding.dismissed'
  | 'gate_finding.put_back'
  | 'report.bulk_undone'
  | 'content_quality.bulk_dismissed'
  | 'settings.deleted'
  | 'fix_dispatch.cancelled'
  | 'ux_run.cloud_requested'
  | 'ux_run.budget_extended'
  | 'ux_run.merged'
  | 'fresh_eyes.account_created'
  | 'fresh_eyes.queued'
  | 'fresh_eyes.test_accounts_set'
  | 'persona.created'
  | 'persona.updated'
  | 'persona.archived'
  | 'ux_captures.uploaded'
  | 'ux_scorecard.viewport_set'
  | 'ux_scorecard.cause_marked'
  | 'ux_scorecard.cause_unmarked'
  | 'ux_timeline.pinned'
  | 'ux_timeline.retention'
  | 'worker.cursor_account_switch'
  // A machine came back with another key of the same person and kept its row (work-heartbeat.ts)
  | 'worker.key_changed'
  // ADR 0109: who pays on a worker (order, caps, stops of its Cursor accounts)
  | 'worker.account_routing_change'
  // ADR 0109: a Cursor key's usage meter turned on or off (opt-in, with a reason), or its caps changed
  | 'byok.usage_settings_changed'
  // ADR 0109 (2026-12-07): which Cursor accounts take turns on an app's fixes
  | 'byok.turns_changed'
  // ADR 0115: another app's saved Supabase token copied to this app after the ownership proof
  | 'byok.supabase_token_reused'
  // ADR 0093: a Slack click acted as a linked member; a member linked or unlinked a Slack user
  | 'slack.action' | 'slack.linked' | 'slack.unlinked'
  | 'pull_request.merged'
  | 'mcp.tool_called'
  | 'mcp.tool_failed'
  | 'org.context_switched'
  | 'project.context_switched'
  | 'org.member_role_changed'
  | 'org.invite_resent'
  | 'org.invite_revoked'
  | 'project.created'
  | 'project.deleted'
  | 'report.deleted'
  | 'report.reporter_replied'
  // A person corrected how the experience broke (ADR 0133): a calibration label.
  | 'report.evidence_set'
  | 'report.breakdown_relabelled'
  | 'report.status_changed'
  // Prompt governance (ADR 0089). Approvals and promotions are written by
  // approve_prompt_rollout in SQL as 'prompt.traffic_approved' / 'prompt.promoted'.
  | 'prompt.version_created'
  | 'prompt.traffic_reduced'
  | 'prompt.deactivated'
  | 'prompt.archived'
  | 'prompt.eval_run'
  | 'prompt.proposal_dismissed'
  // A person approves an AI-written lesson before it is served (ADR 0089 §11).
  | 'lesson.approved'
  // A person rejects a waiting lesson, retires an approved one, or restores either (2026-12-04).
  | 'lesson.rejected'
  | 'lesson.retired'
  | 'lesson.restored'
  // ADR 0090: tamper-evident trail
  | 'prompt.promoted'
  | 'prompt.activated'
  | 'audit.exported'
  | 'audit.pruned'
  | 'mcp_log.pruned'
  | 'org.member_removed'
  | 'queue.breaker_released'
  // A renamed GitHub repository was taken over: written by move_renamed_repository in SQL (ADR 0165).
  | 'repo.renamed'
  // Written by the work_claims trigger (migration 20261202220000), never by code.
  | 'agent_run.started'
  | 'agent_run.finished'

export async function logAudit(
  db: SupabaseClient,
  projectId: string,
  actorId: string,
  action: AuditAction,
  resourceType: string,
  resourceId?: string,
  metadata?: Record<string, unknown>,
  context?: { email?: string; actorType?: string; ip?: string; userAgent?: string },
): Promise<void> {
  auditLog.audit(action, {
    projectId,
    actorId,
    actorType: context?.actorType ?? 'user',
    resourceType,
    resourceId,
    ...(context?.ip ? { ip: context.ip } : {}),
  })

  let failure: string | null = null
  try {
    const { error } = await db.from('audit_logs').insert({
      project_id: projectId,
      actor_id: actorId,
      actor_email: context?.email,
      actor_type: context?.actorType ?? 'user',
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      metadata,
      ip_address: context?.ip,
      user_agent: context?.userAgent,
    })
    if (error) failure = error.message || error.code || 'insert failed'
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err)
  }
  if (failure !== null) noteAuditWriteFailure(action, projectId, failure)
}

/**
 * A non-sensitive audit row that could not be written. The action already
 * happened (sensitive actions use requireAudit in audit-required.ts and do not
 * run without their row), so the failure must be loud, never silent: an
 * error log every time, a per-worker counter, and a Sentry event at most once
 * per action per 10 minutes per worker (the Sentry quota is fixed).
 */
const auditWriteFailures = new Map<string, number>()
const lastReportedAt = new Map<string, number>()
const REPORT_EVERY_MS = 10 * 60_000

function noteAuditWriteFailure(action: string, projectId: string, detail: string): void {
  const count = (auditWriteFailures.get(action) ?? 0) + 1
  auditWriteFailures.set(action, count)
  auditLog.error('Insert failed', { action, projectId, error: detail, failuresThisWorker: count })
  const now = Date.now()
  if (now - (lastReportedAt.get(action) ?? 0) < REPORT_EVERY_MS) return
  lastReportedAt.set(action, now)
  reportError(new Error(`Audit row for ${action} could not be written: ${detail}`), {
    tags: { audit: 'write_failed', audit_action: action },
    extra: { failuresThisWorker: count },
    fingerprint: ['audit-write-failed', action],
  })
}

/** Failed non-sensitive audit writes on this worker, by action. @internal for tests and health. */
export function auditWriteFailureCounts(): Record<string, number> {
  return Object.fromEntries(auditWriteFailures)
}

/** @internal test hook */
export function resetAuditWriteFailures(): void {
  auditWriteFailures.clear()
  lastReportedAt.clear()
}
