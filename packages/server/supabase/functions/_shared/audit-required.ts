/**
 * FILE: audit-required.ts
 * PURPOSE: Fail-closed audit writes for sensitive actions (ADR 0090).
 *
 * A sensitive action (merge, settings change, key mint or revoke, prompt
 * promote or activate, member or role change, SSO change, breaker reset)
 * writes its audit row FIRST. When the row cannot be written, the action does
 * not run and the caller gets 503 AUDIT_UNAVAILABLE. PostgREST gives the edge
 * functions no multi-statement transaction, so "first" is the guarantee: no
 * change without its record. If the action then fails, the route may add a
 * best-effort `logAudit` row with `metadata.outcome = 'failed'`.
 *
 * Every other audit write goes through `logAudit` (audit.ts), which never
 * blocks the action but reports a failed write to Sentry and a counter.
 *
 * Kept apart from audit.ts on purpose: many route suites mock audit.ts as
 * `{ logAudit }`, and this module must run for real in those suites so they
 * can assert the refusal against the fake database.
 */

import type { Context } from 'npm:hono@4'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

import type { AuditAction } from './audit.ts'
import { forwardedClientIp } from './edge-proxy.ts'
import { log } from './logger.ts'
import { reportError } from './sentry.ts'

export interface AuditEntry {
  projectId: string
  actorId: string
  action: AuditAction
  resourceType: string
  resourceId?: string | null
  metadata?: Record<string, unknown>
  email?: string | null
  /** 'user' | 'api_key' | 'system' | … Defaults from the request in requireAudit. */
  actorType?: string
  ip?: string | null
  userAgent?: string | null
}

export const AUDIT_UNAVAILABLE_MESSAGE =
  'Nothing was changed. Mushi Mushi could not record this change in the audit log, so it stopped. Try again in a minute.'

export class AuditWriteError extends Error {
  readonly code = 'AUDIT_UNAVAILABLE'
  constructor(
    readonly action: string,
    readonly detail: string,
  ) {
    super(`Audit row for ${action} could not be written: ${detail}`)
    this.name = 'AuditWriteError'
  }
}

function toRow(entry: AuditEntry, id: string) {
  return {
    id,
    project_id: entry.projectId,
    actor_id: entry.actorId,
    actor_email: entry.email ?? null,
    actor_type: entry.actorType ?? 'user',
    action: entry.action,
    resource_type: entry.resourceType,
    resource_id: entry.resourceId ?? null,
    metadata: entry.metadata ?? null,
    ip_address: entry.ip ?? null,
    user_agent: entry.userAgent ?? null,
  }
}

/**
 * Write the audit row(s) or throw AuditWriteError. An array is one INSERT, so
 * its rows are written together or not at all (one row per project an action
 * reaches). For code without a Hono context (workers, crons): catch it and
 * abort the action.
 */
export async function logAuditRequired(db: SupabaseClient, entry: AuditEntry | AuditEntry[]): Promise<{ ids: string[] }> {
  const entries = Array.isArray(entry) ? entry : [entry]
  const action = entries[0]?.action ?? 'unknown'
  if (entries.length === 0) return { ids: [] }
  const rows = entries.map((e) => toRow(e, crypto.randomUUID()))
  let detail: string | null = null
  try {
    const { error } = await db.from('audit_logs').insert(rows.length === 1 ? rows[0] : rows)
    if (error) detail = error.message || error.code || 'insert failed'
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err)
  }
  if (detail !== null) {
    const failure = new AuditWriteError(action, detail)
    log.error('audit.required_write_failed', { action, projectId: entries[0]?.projectId, rows: rows.length, err: detail })
    reportError(failure, { tags: { audit: 'required_write_failed', audit_action: action } })
    throw failure
  }
  return { ids: rows.map((r) => r.id) }
}

/**
 * The caller's IP as the edge saw it: the IP `api` signed when it forwarded
 * the request (routes in api-loop/api-ext), else Cloudflare's header or the
 * rightmost X-Forwarded-For hop. Never the leftmost hop: the client writes it.
 */
function requestIp(c: Context): Promise<string | null> {
  const secret = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get('SUPABASE_SERVICE_ROLE_KEY')
  return forwardedClientIp((name) => c.req.header(name), secret)
}

/**
 * Route form. Returns null when the row is written (go on with the action),
 * or the 503 response to return: the action must not run.
 *
 *   const refused = await requireAudit(c, db, { projectId, actorId: userId, action: 'api_key.revoked', resourceType: 'project_api_key', resourceId: keyId })
 *   if (refused) return refused
 */
export async function requireAudit(c: Context, db: SupabaseClient, entry: AuditEntry | AuditEntry[]): Promise<Response | null> {
  const ip = await requestIp(c)
  const withRequest = (e: AuditEntry): AuditEntry => ({
    ...e,
    actorType: e.actorType ?? (c.get('authMethod') === 'apiKey' ? 'api_key' : 'user'),
    ip: e.ip ?? ip,
    userAgent: e.userAgent ?? c.req.header('user-agent')?.slice(0, 300) ?? null,
  })
  try {
    await logAuditRequired(db, Array.isArray(entry) ? entry.map(withRequest) : withRequest(entry))
    return null
  } catch (err) {
    if (!(err instanceof AuditWriteError)) throw err
    return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE', message: AUDIT_UNAVAILABLE_MESSAGE } }, 503)
  }
}

const SECRET_SETTING = /secret|token|password|api_?key|dsn|webhook_url|private/i

/**
 * A settings change as it goes into an audit row: each changed key with its
 * new value, except secrets and secret-bearing URLs, which show only whether
 * they were set or cleared. Long values are cut at 200 characters.
 */
export function auditableSettingChanges(updates: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(updates)) {
    if (SECRET_SETTING.test(key)) {
      out[key] = value === null || value === '' ? 'cleared' : 'set'
    } else if (typeof value === 'string') {
      out[key] = value.length > 200 ? `${value.slice(0, 200)}…` : value
    } else {
      const json = JSON.stringify(value)
      out[key] = json !== undefined && json.length > 200 ? `${json.slice(0, 200)}…` : value
    }
  }
  return out
}
