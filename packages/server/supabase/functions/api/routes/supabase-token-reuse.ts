// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/api/routes/supabase-token-reuse.ts
 * PURPOSE: "Use the Supabase token saved for <other app>" (ADR 0115). Two
 *          apps in one workspace often live in one Supabase account. Instead
 *          of copying a token out of Supabase again, an owner or admin of
 *          BOTH apps lets Mushi copy the saved token to this app on the
 *          server. Nobody sees the value: it goes from Vault to the proof call
 *          to a new Vault secret.
 *
 *   GET  /v1/admin/projects/:id/supabase-token/reuse
 *     → { refSet, hasWorkingToken, canReuse, candidates: [{ keyId, appName,
 *         label, keyHint, expiresAt }] }
 *   POST /v1/admin/projects/:id/supabase-token/reuse  { sourceKeyId }
 *     → { keyId, keyHint, label, sourceApp, ref }
 *
 * Accepted only when Mushi's ownership proof (`select 1` through the
 * Management API's read-only query on THIS app's project ref, with that
 * token) succeeds. Nothing is stored before it does. The audit row is
 * written before the copy (ADR 0090); it names both apps and the key's hint,
 * never the value. The copy is a separate Vault secret and key row, so
 * removing or rotating one app's key never breaks the other.
 *
 * Console session only. Served by `api-more` (upload budgets); `api`
 * forwards the path.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { requireFeature } from '../../_shared/entitlements.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { probeByokKey, type ByokProbeResult } from '../../_shared/byok-validation.ts'
import { isSupabaseProjectRef } from '../../_shared/supabase-project-ref.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { retryAfter } from '../../_shared/retry-after.ts'
import { jsonError } from '../shared.ts'
import type { Variables } from '../types.ts'

const log = rootLog.child('supabase-token-reuse')

type Db = ReturnType<typeof getServiceClient>

export interface SupabaseTokenReuseDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  requireByok: MiddlewareHandler
  claimRateLimit: typeof claimTenantRateLimit
  requireAudit: typeof requireAudit
  /** The ownership proof: `select 1` on the ref with the token (byok-validation.ts). */
  prove: (token: string, ref: string) => Promise<ByokProbeResult>
  now: () => Date
}

export const defaultSupabaseTokenReuseDeps: SupabaseTokenReuseDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  requireByok: requireFeature('byok') as MiddlewareHandler,
  claimRateLimit: claimTenantRateLimit,
  requireAudit,
  prove: (token, ref) => probeByokKey('supabase', token, undefined, fetch, { supabaseProjectRef: ref }),
  now: () => new Date(),
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/**
 * Each try proves a token against this app's ref. A low cap keeps the route
 * from being used to learn which projects a saved token reaches.
 */
export const REUSE_TRIES_PER_HOUR = 10

export function registerSupabaseTokenReuseRoutes(
  app: Hono<{ Variables: Variables }>,
  deps: SupabaseTokenReuseDeps = defaultSupabaseTokenReuseDeps,
): void {
  app.get('/v1/admin/projects/:id/supabase-token/reuse', deps.jwtAuth, (c) => listCandidates(c, deps))
  app.post('/v1/admin/projects/:id/supabase-token/reuse', deps.jwtAuth, deps.requireByok, (c) => reuse(c, deps))
}

interface ProjectRow {
  id: string
  name: string | null
  organization_id: string | null
}

interface KeyRow {
  id: string
  project_id: string | null
  provider_slug: string
  vault_secret_id: string | null
  key_hint: string | null
  label: string | null
  status: string
  test_status: string | null
  expires_at?: string | null
}

/** Owners and admins only, read fresh from the workspace's members (not a legacy owner_id fallback). */
async function workspaceRole(db: Db, organizationId: string, userId: string): Promise<string | null> {
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) return null
  return ((data as { role?: string | null } | null)?.role as string | null | undefined) ?? null
}

const isAdmin = (role: string | null) => role === 'owner' || role === 'admin'

async function loadProject(db: Db, id: string): Promise<ProjectRow | null> {
  const { data, error } = await db.from('projects').select('id, name, organization_id').eq('id', id).maybeSingle()
  if (error || !data) return null
  return data as ProjectRow
}

async function projectRef(db: Db, projectId: string): Promise<string | null> {
  const { data } = await db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle()
  const ref = (data as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  return isSupabaseProjectRef(ref) ? ref : null
}

const KEY_COLUMNS = 'id, project_id, provider_slug, vault_secret_id, key_hint, label, status, test_status, expires_at'

/** A source key may be reused: this app's own (not shared) Supabase token, switched on and proven when added. */
function usableSource(k: KeyRow): boolean {
  return k.provider_slug === 'supabase' && Boolean(k.project_id) && k.status === 'active' && k.test_status === 'ok' && Boolean(k.vault_secret_id)
}

/** Who is asking, and the target app, or a refusal. Shared by both routes. */
async function caller(c: Context, deps: SupabaseTokenReuseDeps): Promise<{ db: Db; userId: string; target: ProjectRow } | { response: Response }> {
  if (c.get('authMethod') && c.get('authMethod') !== 'jwt') {
    return { response: jsonError(c, 'CONSOLE_ONLY', 'Reusing a saved Supabase token is done in the console, Settings › AI keys.', 403) }
  }
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return { response: jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400) }
  const userId = c.get('userId') as string
  const db = deps.getServiceClient()
  const target = await loadProject(db, projectId)
  if (!target || !target.organization_id) return { response: jsonError(c, 'NOT_FOUND', 'Project not found', 404) }
  const role = await workspaceRole(db, target.organization_id, userId)
  if (!role) return { response: jsonError(c, 'NOT_FOUND', 'Project not found', 404) }
  if (!isAdmin(role)) {
    return { response: jsonError(c, 'FORBIDDEN', 'Only an owner or admin of this workspace can reuse a saved Supabase token.', 403) }
  }
  return { db, userId, target }
}

async function listCandidates(c: Context, deps: SupabaseTokenReuseDeps): Promise<Response> {
  const who = await caller(c, deps)
  if ('response' in who) return who.response
  const { db, target } = who
  const [ref, siblings, own] = await Promise.all([
    projectRef(db, target.id),
    db.from('projects').select('id, name, organization_id').eq('organization_id', target.organization_id as string).neq('id', target.id),
    db.from('byok_keys').select('id, status, test_status').eq('project_id', target.id).eq('provider_slug', 'supabase'),
  ])
  if (siblings.error) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not list the apps in this workspace. Retry in a moment.', 500)
  const apps = (siblings.data ?? []) as ProjectRow[]
  const names = new Map(apps.map((p) => [p.id, p.name ?? 'Untitled app']))
  let candidates: Array<{ keyId: string; appName: string; label: string | null; keyHint: string | null; expiresAt: string | null }> = []
  if (apps.length > 0) {
    const { data, error } = await db.from('byok_keys').select(KEY_COLUMNS).eq('provider_slug', 'supabase').in('project_id', apps.map((p) => p.id))
    if (error) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not list the saved tokens. Retry in a moment.', 500)
    const today = deps.now().toISOString()
    candidates = ((data ?? []) as KeyRow[])
      .filter(usableSource)
      .filter((k) => !k.expires_at || k.expires_at > today)
      .map((k) => ({ keyId: k.id, appName: names.get(k.project_id as string) ?? 'Untitled app', label: k.label, keyHint: k.key_hint, expiresAt: k.expires_at ?? null }))
      .sort((a, b) => a.appName.localeCompare(b.appName))
  }
  const hasWorkingToken = ((own.data ?? []) as Array<{ status: string; test_status: string | null }>).some((k) => k.status === 'active' && k.test_status === 'ok')
  return c.json({ ok: true, data: { refSet: ref !== null, hasWorkingToken, canReuse: ref !== null && candidates.length > 0, candidates } })
}

async function reuse(c: Context, deps: SupabaseTokenReuseDeps): Promise<Response> {
  const who = await caller(c, deps)
  if ('response' in who) return who.response
  const { db, userId, target } = who
  const body = (await c.req.json().catch(() => null)) as { sourceKeyId?: unknown } | null
  const sourceKeyId = typeof body?.sourceKeyId === 'string' ? body.sourceKeyId : ''
  if (!UUID_RE.test(sourceKeyId)) return jsonError(c, 'VALIDATION_ERROR', 'Choose the app whose saved token to use.', 400)

  // The source: another app's own Supabase token, in the same workspace, and the caller an owner or admin there too.
  const { data: keyData, error: keyError } = await db.from('byok_keys').select(KEY_COLUMNS).eq('id', sourceKeyId).maybeSingle()
  if (keyError) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not read the saved token. Retry in a moment.', 500)
  const source = keyData as KeyRow | null
  const sourceApp = source?.project_id ? await loadProject(db, source.project_id) : null
  if (!source || !sourceApp || source.project_id === target.id || sourceApp.organization_id !== target.organization_id) {
    return jsonError(c, 'NOT_FOUND', 'No saved Supabase token with that id in this workspace.', 404)
  }
  if (!isAdmin(await workspaceRole(db, sourceApp.organization_id as string, userId))) {
    return jsonError(c, 'FORBIDDEN', `Only an owner or admin of ${sourceApp.name ?? 'that app'} can reuse its token.`, 403)
  }
  if (!usableSource(source)) {
    return jsonError(c, 'NOT_USABLE', `The token saved for ${sourceApp.name ?? 'that app'} is not working there now. Fix it there first, or add a new token here.`, 409)
  }
  if (source.expires_at && source.expires_at <= deps.now().toISOString()) {
    return jsonError(c, 'NOT_USABLE', `The token saved for ${sourceApp.name ?? 'that app'} has expired. Add a new token here.`, 409)
  }
  const ref = await projectRef(db, target.id)
  if (!ref) {
    return jsonError(c, 'NO_PROJECT_REF', "Set this app's Supabase project ref in Settings › General first. Mushi Mushi proves the token against it.", 409)
  }

  const rate = await deps.claimRateLimit(db as never, `project:${target.id}:supabase_token_reuse`, REUSE_TRIES_PER_HOUR, 3600)
  if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `At most ${REUSE_TRIES_PER_HOUR} tries an hour. Try again later.`, 429))

  const { data: secret, error: vaultReadError } = await db.rpc('vault_get_secret', { secret_id: source.vault_secret_id })
  if (vaultReadError || typeof secret !== 'string' || !secret) {
    log.warn('saved Supabase token could not be read from Vault', { code: vaultReadError?.code ?? null })
    return jsonError(c, 'VAULT_READ_FAILED', 'Mushi Mushi could not read the saved token. Retry in a moment.', 500)
  }

  // Already here? Same token, nothing to do.
  const { data: ownKeys } = await db.from('byok_keys').select('id, vault_secret_id').eq('project_id', target.id).eq('provider_slug', 'supabase')
  for (const k of (ownKeys ?? []) as Array<{ id: string; vault_secret_id: string | null }>) {
    if (!k.vault_secret_id) continue
    const { data: other } = await db.rpc('vault_get_secret', { secret_id: k.vault_secret_id })
    if (other === secret) return jsonError(c, 'DUPLICATE_KEY', 'This app already has this token.', 409)
  }

  // The proof: the token must reach THIS app's project. Nothing is stored before it passes.
  const proof = await deps.prove(secret, ref)
  if (proof.status !== 'ok') {
    return jsonError(
      c,
      'PROOF_FAILED',
      `The token saved for ${sourceApp.name ?? 'that app'} does not reach ${ref}, so Mushi Mushi did not save it here. Create a read-only token that includes ${target.name ?? 'this app'}'s Supabase project (${ref}) in Supabase › Account › Access tokens, then paste it here under Supabase (read-only) › Add key.`,
      422,
      { httpStatus: proof.httpStatus },
    )
  }

  const label = `${(source.label ?? 'Supabase token').slice(0, 70)} (from ${(sourceApp.name ?? 'another app').slice(0, 24)})`
  const refused = await deps.requireAudit(c as never, db as never, {
    projectId: target.id,
    actorId: userId,
    action: 'byok.supabase_token_reused',
    resourceType: 'byok_key',
    resourceId: source.id,
    metadata: { source_project_id: sourceApp.id, source_key_id: source.id, key_hint: source.key_hint, ref, proof: 'select_1_ok' },
  })
  if (refused) return refused

  const { data: secretId, error: storeError } = await db.rpc('vault_store_secret', {
    secret_name: `mushi/byok/${target.id}/supabase/${deps.now().getTime()}`,
    secret_value: secret,
  })
  if (storeError || !secretId) {
    log.error('vault_store_secret failed for a reused Supabase token', { code: storeError?.code ?? null })
    return jsonError(c, 'VAULT_WRITE_FAILED', 'The token could not be stored securely. Retry in a moment.', 500)
  }
  const now = deps.now().toISOString()
  const { data: row, error: insertError } = await db
    .from('byok_keys')
    .insert({
      project_id: target.id,
      organization_id: null,
      provider_slug: 'supabase',
      vault_secret_id: secretId,
      key_hint: source.key_hint,
      label,
      priority: 100,
      status: 'active',
      test_status: 'ok',
      last_tested_at: now,
      created_by: userId,
      ...(source.expires_at ? { expires_at: source.expires_at } : {}),
    })
    .select('id')
    .single()
  if (insertError || !row) {
    try {
      await db.rpc('vault_delete_secret_by_id', { secret_id: secretId })
    } catch {
      /* best-effort orphan cleanup */
    }
    return jsonError(c, 'DB_ERROR', 'The token could not be saved. Retry in a moment.', 500)
  }
  const keyId = (row as { id: string }).id
  try {
    await db.from('byok_audit_log').insert([
      { project_id: target.id, provider: 'supabase', action: 'added', actor_user_id: userId, meta: { key_id: keyId, scope: 'project', reused_from_key_id: source.id, reused_from_project_id: sourceApp.id } },
      { project_id: target.id, provider: 'supabase', action: 'tested', actor_user_id: userId, meta: { key_id: keyId, status: 'ok', http_status: proof.httpStatus } },
    ])
  } catch {
    /* best-effort: the required audit row is already written */
  }
  return c.json({ ok: true, data: { keyId, keyHint: source.key_hint, label, sourceApp: sourceApp.name ?? 'another app', ref } })
}
