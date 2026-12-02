import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'

const auditLog = log.child('audit')

export type AuditAction = 'report.created' | 'report.classified' | 'report.triaged' | 'report.fixed'
  | 'api_key.created' | 'api_key.revoked' | 'settings.updated'
  | 'user.logged_in' | 'user.logged_out'
  | 'fix.attempted' | 'fix.reviewed' | 'fix.merge'
  | 'integration.synced' | 'plugin.executed'
  | 'billing.checkout_started' | 'billing.plan_changed' | 'billing.subscription_changed' | 'billing.payment_failed'
  | 'support.ticket_created' | 'support.ticket_status_changed' | 'support.ticket_cancelled'
  | 'compliance.retention.updated'
  | 'compliance.dsar.created' | 'compliance.dsar.updated'
  | 'compliance.soc2.evidence_refreshed'
  // v2 inventory + gates audit actions (whitepaper §4.1, §5)
  | 'inventory.ingest' | 'inventory.reconcile' | 'inventory.gates_run'
  | 'inventory.test_gen' | 'inventory.status_changed'
  | 'inventory.proposal.edit' | 'inventory.proposal.accept' | 'inventory.proposal.discard'
  | 'inventory.settings.update'
  | 'gate_finding.dismissed'
  | 'report.bulk_undone'
  | 'content_quality.bulk_dismissed'
  | 'settings.deleted'
  | 'fix_dispatch.cancelled'
  | 'ux_run.cloud_requested'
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
  | 'report.reporter_replied'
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

  await db.from('audit_logs').insert({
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
  }).then(({ error }) => {
    if (error) auditLog.error('Insert failed', { action, error: error.message })
  })
}
