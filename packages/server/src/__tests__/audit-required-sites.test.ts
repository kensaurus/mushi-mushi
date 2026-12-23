/**
 * FILE: audit-required-sites.test.ts
 * PURPOSE: Ratchet for ADR 0090. Every sensitive action below must write its
 *          audit row with requireAudit / logAuditRequired BEFORE the change it
 *          records, so the action refuses when the row cannot be written.
 *
 * Adding a sensitive route? Add it here. Removing a row from this list needs
 * a reason in the ADR. Each entry names the handler (a route string or a
 * function) and the first statement that changes something; the required
 * audit call must come before it inside that handler.
 *
 * Audited in SQL instead (no requireAudit, which would write a second row):
 *   - prompt promote / activate: PATCH /v1/admin/prompt-lab/prompts/:id and
 *     POST /v1/admin/prompt-lab/prompts/:id/approve go through
 *     _shared/prompt-rollout.ts to the approve_prompt_rollout RPC, which
 *     updates prompt_versions and inserts the audit_logs row in one
 *     transaction (prompts track, migration 20261202210000), and a guard
 *     trigger refuses any other write that raises traffic or activates.
 *   - safety-stop resets and switches go through requireAudit in the breakers
 *     track's api/routes/safety.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROUTES = resolve(__dirname, '../../supabase/functions/api/routes')

interface Site {
  file: string
  /** Text that starts the handler: a route registration or a function header. */
  handler: string
  /** The first statement that makes the change. */
  change: string
}

const SITES: Site[] = [
  // API keys: mint, rotate, revoke.
  { file: 'project-keys.ts', handler: "app.post('/v1/admin/auth/register'", change: ".from('project_api_keys').insert(" },
  { file: 'project-keys.ts', handler: "app.post('/v1/admin/projects/:id/keys'", change: 'mintProjectApiKey(' },
  { file: 'project-keys.ts', handler: "app.post('/v1/admin/projects/:id/keys/rotate'", change: ".from('project_api_keys')\n      .insert(" },
  { file: 'project-keys.ts', handler: "app.delete('/v1/admin/projects/:id/keys/:keyId'", change: '.update({\n        is_active: false' },
  { file: 'cli-auth.ts', handler: "app.post('/v1/cli/projects/:id/keys'", change: ".from('project_api_keys').insert(" },
  { file: 'cli-auth.ts', handler: "if (c.get('deviceClient') === 'lazycow')", change: 'await mintProjectApiKey(' },
  { file: 'cli-auth.ts', handler: "app.delete('/v1/cli/projects/:id/keys/:keyPrefix/revoke'", change: '.update({ is_active: false' },
  { file: 'mcp-oauth.ts', handler: 'const oauthKeyScopes = approvedKeyScopes(', change: ".from('project_api_keys').insert(" },
  { file: 'mcp-admin.ts', handler: "parent.delete('/v1/admin/mcp/account-keys/:keyId'", change: '.update({ is_active: false' },
  { file: 'mcp-connections.ts', handler: "app.delete('/v1/admin/mcp/connections/:clientId'", change: '.update({ is_active: false' },
  { file: 'ci.ts', handler: 'async function mintRunnerKey', change: 'deps.mintKey(' },
  { file: 'ops.ts', handler: 'async function mintOpsKey', change: 'deps.mintKey(' },
  { file: 'work.ts', handler: 'async function mintWorkerKey', change: ".from('project_api_keys')\n    .insert(" },
  { file: 'work.ts', handler: 'async function deleteHost', change: ".from('work_hosts').update(" },
  { file: 'work.ts', handler: 'async function setHostLanesPaused', change: ".from('work_lanes')\n      .update({ paused" },
  // Local models P0 (release 9): which small AI tasks a local model may shadow.
  { file: 'ai-stages.ts', handler: "app.put('/v1/admin/costs/ai-task-policies'", change: ".from('project_settings').update(" },
  // ADR 0109: who pays on a worker (order, caps, stops of its Cursor accounts).
  { file: 'work-status.ts', handler: 'async function setAccountRouting', change: ".from('work_hosts').update(" },
  { file: 'byok-usage-meter.ts', handler: "'/v1/admin/byok/keys/:keyId/usage-meter'", change: ".from('byok_keys')" },
  // ADR 0115: another app's saved Supabase token copied here (after the proof, before the copy).
  { file: 'supabase-token-reuse.ts', handler: 'async function reuse(', change: "db.rpc('vault_store_secret'" },
  { file: 'projects-crud.ts', handler: 'let autoKey', change: ".from('project_api_keys').insert(" },
  // Project delete.
  // The one path for a project delete, also used when a person closes their account.
  { file: '../project-delete.ts', handler: 'export async function deleteProjectCompletely', change: 'moveBillingAnchors(' },
  // One report deleted from the console.
  { file: 'report-delete.ts', handler: 'async function deleteReport', change: 'deleteStoredObject(' },
  // Members and roles.
  { file: 'organizations.ts', handler: "app.patch('/v1/org/:id/members/:userId'", change: "fn: 'team_set_member_role'" },
  { file: 'organizations.ts', handler: "app.delete('/v1/org/:id/members/:userId'", change: "fn: 'team_remove_member'" },
  { file: 'organizations.ts', handler: "app.post('/v1/org/:id/invitations'", change: ".insert({ id: inviteId" },
  { file: 'organizations.ts', handler: "app.delete('/v1/org/:id/invitations/:invitationId'", change: '.update({ revoked_at: nowIso' },
  // SSO.
  { file: 'sso-audit.ts', handler: "app.post('/v1/admin/sso'", change: ".from('enterprise_sso_configs')\n      .insert(" },
  { file: 'sso-audit.ts', handler: "app.delete('/v1/admin/sso/:id'", change: "method: 'DELETE'" },
  // Settings, retention, breaker.
  { file: 'settings-research.ts', handler: "app.patch('/v1/admin/settings'", change: ".from('project_settings')\n      .upsert(" },
  { file: 'admin-ops.ts', handler: "app.put('/v1/admin/compliance/retention/:projectId'", change: ".from('project_retention_policies')\n      .upsert(" },
  { file: 'queue.ts', handler: "app.post('/v1/admin/queue/flush-queued'", change: ".update({ status: 'new' })" },
  // Key scope changes (ADR 0088).
  { file: 'project-keys.ts', handler: "app.patch('/v1/admin/projects/:id/keys/:keyId/scopes'", change: '.update({ scopes: next.scopes })' },
  // Merges: every caller goes through the one gated merge (ADR 0088).
  { file: 'fix-merge-run.ts', handler: 'export async function runFixMerge', change: 'gatedMergePullRequest(db, {' },
  { file: 'pull-requests.ts', handler: "app.post('/v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge'", change: 'gatedMergePullRequest(db, {' },
  // Merges this track owns.
  { file: 'ux-runs.ts', handler: "app.post('/v1/admin/projects/:pid/ux-runs/:runId/merge'", change: 'gatedMergePullRequest(' },
  { file: 'sdk-upgrade.ts', handler: "app.post('/v1/admin/projects/:pid/sdk-upgrade/:id/merge'", change: ".update({ release_status: 'merging' })" },
  // A person approves an AI-written lesson before agents read it (ADR 0089 §11).
  { file: 'lessons.ts', handler: "app.post('/v1/admin/lessons/:id/approve'", change: '.update({ approved_at: new Date().toISOString(), approved_by: userId })' },
  { file: 'lessons.ts', handler: "app.post('/v1/admin/lessons/approve-many'", change: '.update({ approved_at: new Date().toISOString(), approved_by: userId })' },
  // Data-subject requests fulfilled from the console (DPA review G-14).
  { file: 'dsar-actions.ts', handler: 'export async function handleDsarExport', change: 'deps.exportSubject(' },
  { file: 'dsar-actions.ts', handler: 'export async function handleDsarErase', change: 'deps.erase(' },
  // Automatic merge on proof (a worker, no Hono context: logAuditRequired).
  { file: '../../fix-verifier/index.ts', handler: 'async function mergeVerified', change: '(deps.merge ?? gatedMergePullRequest)(' },
]

/** The handler's text: from its start to the next route registration or top-level function. */
function handlerBody(src: string, start: string): string {
  const at = src.indexOf(start)
  if (at < 0) return ''
  const rest = src.slice(at + start.length)
  const next = rest.search(/\n {2}(app|parent)\.(get|post|put|patch|delete)\(|\n(export )?(async )?function /)
  return start + (next < 0 ? rest : rest.slice(0, next))
}

describe('sensitive actions write their audit row first (ADR 0090)', () => {
  for (const site of SITES) {
    it(`${site.file}: ${site.handler}`, () => {
      const src = readFileSync(resolve(ROUTES, site.file), 'utf8')
      const body = handlerBody(src, site.handler)
      expect(body, `handler not found: ${site.handler}`).not.toBe('')
      const change = body.indexOf(site.change)
      expect(change, `change statement not found: ${site.change}`).toBeGreaterThan(0)
      const auditAt = body.search(/\b(requireAudit|logAuditRequired)\(/)
      expect(auditAt, 'no requireAudit / logAuditRequired in the handler').toBeGreaterThan(0)
      expect(auditAt, 'the audit row must be written before the change').toBeLessThan(change)
    })
  }
})
