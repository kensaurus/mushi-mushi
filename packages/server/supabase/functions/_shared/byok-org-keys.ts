/**
 * FILE: packages/server/supabase/functions/_shared/byok-org-keys.ts
 * PURPOSE: An organization's AI keys without an app (lead, 2026-12-05):
 *          the keys shared by the organization and the keys its owners saved
 *          for all their apps (ADR 0023, ADR 0031). A company organization
 *          with no apps had no page for them, so a dead key there could only
 *          be removed with SQL.
 *
 *          Also: an owner or admin may remove another owner's key for all
 *          their apps, but only when it is dead right now. A key for all apps
 *          serves every organization its owner owns, so removing a working one
 *          would take it from places the remover does not run. Mushi tests it
 *          first; only the provider's own refusal (HTTP 401/403, error_auth)
 *          counts. A timeout, a rate limit or an unreadable secret refuses.
 *          The removal is audited before it happens, and the key's owner is
 *          emailed.
 *
 *          Imported by api-loop only (api is at its upload size limit).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { probeByokKey, validateOpenAiBaseUrl, type ByokProvider } from './byok-validation.ts'
import { canManageSharedKeys } from './byok-scope.ts'
import { sendTransactionalEmail } from './email.ts'
import { buildBudgetAlertEmail } from './usage-alert-email.ts'
import { consolePageUrl } from './console-page-url.ts'
import { log } from './logger.ts'

const olog = log.child('byok-org-keys')

/** An id that cannot carry PostgREST filter syntax. */
const PLAIN_ID_RE = /^[A-Za-z0-9-]+$/

export interface OrgKeyScope {
  organizationId: string
  /** Users with role owner: their keys for all apps serve this organization (ADR 0031). */
  ownerUserIds: string[]
}

/**
 * PostgREST `.or()` filter for an organization's keys: its shared rows and
 * its owners' rows for all apps. No app row ever matches: those belong to one
 * app and are managed there.
 */
export function orgKeyFilter(scope: OrgKeyScope): string {
  if (!PLAIN_ID_RE.test(scope.organizationId)) throw new Error('orgKeyFilter: invalid organizationId')
  const parts = [`organization_id.eq.${scope.organizationId}`]
  const owners = [...new Set(scope.ownerUserIds)]
  for (const id of owners) if (!PLAIN_ID_RE.test(id)) throw new Error('orgKeyFilter: invalid owner id')
  if (owners.length === 1) parts.push(`owner_user_id.eq.${owners[0]}`)
  else if (owners.length > 1) parts.push(`owner_user_id.in.(${owners.join(',')})`)
  return parts.join(',')
}

export interface OrgKeyRow {
  id: string
  provider_slug: string
  organization_id: string | null
  owner_user_id: string | null
  project_id?: string | null
  vault_secret_id: string | null
  base_url?: string | null
  key_hint?: string | null
  created_by?: string | null
}

/**
 * Why a key fails, in one of a fixed set of sentences. `byok_keys.last_error`
 * is the provider's own text (it can name accounts, request ids, contacts),
 * so it never leaves the server.
 */
export function orgKeyProblem(row: { status?: string | null; test_status?: string | null }): string | null {
  if (row.test_status === 'error_auth' || row.status === 'auth_failed') return 'The provider rejected this key.'
  if (row.test_status === 'error_quota' || row.status === 'quota_exhausted') return 'The account is rate-limited or out of quota.'
  if (row.test_status === 'error_network') return 'Mushi Mushi could not reach the provider to test this key.'
  return null
}

export type OrgKeyRemoval = 'yes' | 'if_dead' | 'no'

/**
 * Pure: what this person may do with one of the organization's keys.
 *   - a shared key: owners and admins remove it;
 *   - their own key for all apps: they remove it;
 *   - another owner's key for all apps: owners and admins remove it only when
 *     Mushi finds it dead (if_dead); others cannot.
 * A row of no scope this page knows is never removable here.
 */
export function orgKeyRemoval(row: Pick<OrgKeyRow, 'organization_id' | 'owner_user_id' | 'project_id'>, scope: OrgKeyScope, actor: { userId: string; role: string | null }): OrgKeyRemoval {
  const admin = canManageSharedKeys(actor.role)
  if (row.project_id) return 'no'
  if (row.organization_id) return row.organization_id === scope.organizationId && admin ? 'yes' : 'no'
  if (row.owner_user_id) {
    if (!scope.ownerUserIds.includes(row.owner_user_id)) return 'no'
    if (row.owner_user_id === actor.userId) return 'yes'
    return admin ? 'if_dead' : 'no'
  }
  return 'no'
}

export type DeadCheck =
  | { dead: true; detail: string }
  | { dead: false; code: 'KEY_STILL_WORKS' | 'KEY_NOT_CONFIRMED'; detail: string; testStatus: string | null }

export interface DeadCheckDeps {
  probe?: typeof probeByokKey
  fetchImpl?: typeof fetch
}

/**
 * Test the key now. Dead only when the provider refuses the credential itself
 * (error_auth); anything uncertain is KEY_NOT_CONFIRMED, never dead.
 */
export async function checkKeyDeadNow(db: SupabaseClient, row: OrgKeyRow, deps: DeadCheckDeps = {}): Promise<DeadCheck> {
  const unsure = (detail: string): DeadCheck => ({ dead: false, code: 'KEY_NOT_CONFIRMED', detail, testStatus: null })
  if (row.provider_slug === 'supabase') return unsure('A Supabase token is tested against one app, so Mushi Mushi cannot test it here.')
  let baseUrl: string | undefined
  if (row.provider_slug === 'openai' && row.base_url) {
    const allow = (Deno.env.get('MUSHI_OPENAI_BASE_URL_ALLOWLIST') ?? '').split(',').map((h) => h.trim()).filter(Boolean)
    const v = validateOpenAiBaseUrl(row.base_url, allow)
    if (!v.ok) return unsure('Its server address is not allowed, so Mushi Mushi could not test it.')
    baseUrl = v.value
  }
  const { data: secret, error } = await db.rpc('vault_get_secret', { secret_id: row.vault_secret_id })
  if (error || typeof secret !== 'string' || !secret) return unsure('Mushi Mushi could not read the key to test it.')
  let probe
  try {
    probe = await (deps.probe ?? probeByokKey)(row.provider_slug as ByokProvider, secret, baseUrl, deps.fetchImpl ?? fetch, {})
  } catch {
    return unsure('The test did not finish.')
  }
  // Keep the row's status true to the test, whatever happens next.
  await db
    .from('byok_keys')
    .update({ status: probe.keyStatus, test_status: probe.status, last_tested_at: new Date().toISOString(), last_error: probe.status === 'ok' ? null : probe.detail })
    .eq('id', row.id)
  if (probe.status === 'error_auth') return { dead: true, detail: probe.detail }
  if (probe.status === 'ok') return { dead: false, code: 'KEY_STILL_WORKS', detail: probe.detail, testStatus: probe.status }
  return { dead: false, code: 'KEY_NOT_CONFIRMED', detail: probe.detail, testStatus: probe.status }
}

const PROVIDER_NAME: Record<string, string> = {
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  firecrawl: 'Firecrawl',
  browserbase: 'Browserbase',
  cursor: 'Cursor',
  supabase: 'Supabase',
}

export function providerName(slug: string): string {
  return PROVIDER_NAME[slug] ?? slug
}

/**
 * Audit row for a removal from the organization page, written BEFORE the
 * removal (ADR 0090). byok_audit_log.project_id is nullable with an
 * organization_id since migration 20261207110000; before it, an organization
 * with an app falls back to that app. Returns an error sentence, or null.
 */
export async function auditOrgKeyRemoval(
  db: SupabaseClient,
  input: { organizationId: string; provider: string; actorUserId: string; meta: Record<string, unknown> },
): Promise<string | null> {
  const base = { provider: input.provider, action: 'removed', actor_user_id: input.actorUserId, meta: { ...input.meta, organizationId: input.organizationId, via: 'organization' } }
  const { error } = await db.from('byok_audit_log').insert({ ...base, project_id: null, organization_id: input.organizationId })
  if (!error) return null
  // 42703: no organization_id column yet; 23502: project_id still NOT NULL.
  if (error.code !== '42703' && error.code !== '23502') return error.message || 'insert failed'
  const { data: first } = await db.from('projects').select('id').eq('organization_id', input.organizationId).order('created_at', { ascending: true }).limit(1).maybeSingle()
  const projectId = (first as { id?: string } | null)?.id
  if (!projectId) return 'the audit log needs migration 20261207110000 for an organization with no apps'
  const { error: again } = await db.from('byok_audit_log').insert({ ...base, project_id: projectId })
  return again ? again.message || 'insert failed' : null
}

/** Email the owner of a removed key. Returns whether it was sent; never throws. */
export async function emailKeyOwnerRemoved(
  db: SupabaseClient,
  input: { ownerUserId: string; actorUserId: string; organizationName: string; provider: string; keyHint: string | null; detail: string },
  send: typeof sendTransactionalEmail = sendTransactionalEmail,
): Promise<boolean> {
  try {
    const { data } = await db.rpc('get_user_emails_by_ids', { p_user_ids: [input.ownerUserId, input.actorUserId] })
    const emails = (data ?? []) as Array<{ id?: string; user_id?: string; email?: string }>
    const emailOf = (id: string) => emails.find((e) => (e.id ?? e.user_id) === id)?.email ?? null
    const to = emailOf(input.ownerUserId)
    if (!to) return false
    const who = emailOf(input.actorUserId) ?? 'An owner or admin'
    const name = providerName(input.provider)
    const hint = input.keyHint ? ` (${input.keyHint})` : ''
    const subject = `Your ${name} key was removed from ${input.organizationName}`
    const text = [
      `${who}, an owner or admin of ${input.organizationName}, removed your ${name} key${hint} that you saved for all your apps.`,
      `Mushi Mushi tested it just before: ${name} rejected it (${input.detail}), so it could not run anything. It is removed from every organization it served.`,
      `To use ${name} again, add a working key in Settings, AI keys: ${consolePageUrl('settings?tab=keys')}`,
    ].join('\n\n')
    const mail = buildBudgetAlertEmail(subject, text)
    const r = await send({ to, subject: mail.subject, html: mail.html, text: mail.text, tags: { kind: 'byok_key_removed' } })
    if (!r.ok) olog.warn('key owner not emailed', { reason: r.reason ?? r.error })
    return r.ok
  } catch (err) {
    olog.warn('key owner not emailed', { err: String(err).slice(0, 200) })
    return false
  }
}
