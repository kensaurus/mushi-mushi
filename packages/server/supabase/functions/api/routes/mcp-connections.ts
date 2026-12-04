/**
 * FILE: packages/server/supabase/functions/api/routes/mcp-connections.ts
 * PURPOSE: Connected apps: the MCP clients (Claude, Cursor, ...) the signed-in
 *          user approved on the consent page, and one Remove for each.
 *          Served by api-ext (api size budget); api forwards the paths.
 *
 *   GET    /v1/admin/mcp/connections[?project_id=]  — the caller's own connections
 *   DELETE /v1/admin/mcp/connections/:clientId      — remove one
 *
 * A connection is (OAuth client, user). Its keys are the ones its approvals
 * minted (mcp_oauth_requests.api_key_id) and the ones its refresh tokens renew
 * (mcp_oauth_refresh_tokens.api_key_id); connections made before refresh tokens
 * are linked through the approval only.
 *
 * Remove, in order (ADR 0090, ADR 0097):
 *   1. one api_key.revoked audit row per project each key reaches, fail-closed;
 *   2. every key the connection minted stops working;
 *   3. its refresh tokens are spent, so a refresh answers invalid_grant;
 *   4. an approval whose code was never exchanged can no longer hand one out;
 *   5. the client's registration is deleted only when it was registered by
 *      dynamic registration (no metadata document: those are shared by URL)
 *      and no other user has a connection or a sign-in in progress with it.
 *      Otherwise only this user's access ends, and the answer says so.
 * JWT only: an MCP key can neither list nor remove connections.
 */
import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { accessibleProjectIds } from '../../_shared/project-access.ts'
import { oauthKeyProjectIds } from '../../_shared/mcp-oauth-key-reach.ts'
import { dbError } from '../shared.ts'

type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_COLUMNS = 'id, key_prefix, label, scopes, project_id, is_org_scoped, owner_user_id, allowed_project_ids, created_at, last_seen_at'
const LINK_LIMIT = 1000

interface KeyRow {
  id: string
  key_prefix: string | null
  label: string | null
  scopes: string[] | null
  project_id: string | null
  is_org_scoped: boolean | null
  owner_user_id: string | null
  allowed_project_ids: string[] | null
  created_at: string
  last_seen_at: string | null
}

interface DbResult<T> {
  data: T[] | null
  error: { message?: string; code?: string } | null
}

/** clientId → key ids, for the caller's own approvals and refresh tokens. */
async function connectionKeyIds(db: Db, userId: string, clientId?: string): Promise<{ links: Map<string, Set<string>>; error: DbResult<unknown>['error'] }> {
  let requests = db
    .from('mcp_oauth_requests')
    .select('client_id, api_key_id')
    .eq('user_id', userId)
    .eq('status', 'approved')
    .not('api_key_id', 'is', null)
  let tokens = db.from('mcp_oauth_refresh_tokens').select('client_id, api_key_id').eq('user_id', userId)
  if (clientId) {
    requests = requests.eq('client_id', clientId)
    tokens = tokens.eq('client_id', clientId)
  }
  const [r, t] = (await Promise.all([requests.limit(LINK_LIMIT), tokens.limit(LINK_LIMIT)])) as [
    DbResult<{ client_id: string; api_key_id: string | null }>,
    DbResult<{ client_id: string; api_key_id: string | null }>,
  ]
  const links = new Map<string, Set<string>>()
  if (r.error || t.error) return { links, error: r.error ?? t.error }
  for (const row of [...(r.data ?? []), ...(t.data ?? [])]) {
    if (!row.api_key_id) continue
    const id = String(row.client_id).toLowerCase()
    const set = links.get(id) ?? new Set<string>()
    set.add(row.api_key_id)
    links.set(id, set)
  }
  return { links, error: null }
}

/**
 * The active keys among `ids` that belong to this user's connection: a project
 * key it approved, or an account key it owns.
 */
async function activeKeys(db: Db, userId: string, ids: string[]): Promise<DbResult<KeyRow>> {
  if (ids.length === 0) return { data: [], error: null }
  const res = (await db.from('project_api_keys').select(KEY_COLUMNS).in('id', ids).eq('is_active', true)) as DbResult<KeyRow>
  if (res.error) return res
  return { data: (res.data ?? []).filter((k) => !k.is_org_scoped || k.owner_user_id === userId), error: null }
}

/** True when another user holds a connection, or has a sign-in in progress, with this client. */
async function clientUsedByOthers(db: Db, userId: string, clientId: string, nowMs: number): Promise<boolean | 'unknown'> {
  const others = `user_id.is.null,user_id.neq.${userId}`
  const [tokens, requests] = (await Promise.all([
    db.from('mcp_oauth_refresh_tokens').select('api_key_id').eq('client_id', clientId).neq('user_id', userId).limit(1),
    db.from('mcp_oauth_requests').select('status, expires_at, api_key_id').eq('client_id', clientId).or(others).limit(LINK_LIMIT),
  ])) as [DbResult<{ api_key_id: string }>, DbResult<{ status: string; expires_at: string; api_key_id: string | null }>]
  if (tokens.error || requests.error) return 'unknown'
  if ((tokens.data ?? []).length > 0) return true
  const rows = requests.data ?? []
  if (rows.some((r) => r.status === 'pending' && Date.parse(r.expires_at) > nowMs)) return true
  const approvedKeys = rows.filter((r) => r.status === 'approved' && r.api_key_id).map((r) => r.api_key_id as string)
  if (approvedKeys.length === 0) return false
  const { data, error } = (await db.from('project_api_keys').select('id').in('id', approvedKeys).eq('is_active', true).limit(1)) as DbResult<{ id: string }>
  if (error) return 'unknown'
  return (data ?? []).length > 0
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

export function registerMcpConnectionRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/mcp/connections', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectFilter = (c.req.query('project_id') ?? '').trim()
    if (projectFilter && !UUID_RE.test(projectFilter)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'project_id must be a project id.' } }, 400)
    }
    const db = getServiceClient()
    const { links, error: linkErr } = await connectionKeyIds(db, userId)
    if (linkErr) return dbError(c, linkErr)
    const allIds = [...new Set([...links.values()].flatMap((s) => [...s]))]
    const keysRes = await activeKeys(db, userId, allIds)
    if (keysRes.error) return dbError(c, keysRes.error)
    const keyById = new Map((keysRes.data ?? []).map((k) => [k.id, k]))

    const reachable = new Set(await accessibleProjectIds(db, userId))
    const reaches = (k: KeyRow, pid: string) =>
      k.project_id ? k.project_id === pid : k.allowed_project_ids === null ? reachable.has(pid) : k.allowed_project_ids.includes(pid)

    const groups: Array<{ clientId: string; keys: KeyRow[] }> = []
    for (const [clientId, ids] of links) {
      const keys = [...ids].map((id) => keyById.get(id)).filter((k): k is KeyRow => Boolean(k))
      if (keys.length === 0) continue
      if (projectFilter && !keys.some((k) => reaches(k, projectFilter))) continue
      groups.push({ clientId, keys })
    }

    const clientIds = groups.map((g) => g.clientId)
    const projectIds = [...new Set(groups.flatMap((g) => g.keys.flatMap((k) => (k.project_id ? [k.project_id] : k.allowed_project_ids ?? []))))].filter((id) => reachable.has(id))
    const [clientsRes, projectsRes] = (await Promise.all([
      clientIds.length > 0
        ? db.from('mcp_oauth_clients').select('client_id, client_name, metadata_url').in('client_id', clientIds)
        : Promise.resolve({ data: [], error: null }),
      projectIds.length > 0 ? db.from('projects').select('id, name').in('id', projectIds) : Promise.resolve({ data: [], error: null }),
    ])) as [DbResult<{ client_id: string; client_name: string | null; metadata_url: string | null }>, DbResult<{ id: string; name: string }>]
    if (clientsRes.error) return dbError(c, clientsRes.error)
    if (projectsRes.error) return dbError(c, projectsRes.error)
    const clients = new Map((clientsRes.data ?? []).map((r) => [String(r.client_id).toLowerCase(), r]))
    const names = new Map((projectsRes.data ?? []).map((p) => [p.id, p.name]))

    const connections = groups.map(({ clientId, keys }) => {
      const client = clients.get(clientId)
      const allProjects = keys.some((k) => !k.project_id && k.allowed_project_ids === null)
      const picked = [...new Set(keys.flatMap((k) => (k.project_id ? [k.project_id] : k.allowed_project_ids ?? [])))]
      const lastUsed = keys.map((k) => k.last_seen_at).filter((t): t is string => Boolean(t)).sort().at(-1) ?? null
      return {
        client_id: clientId,
        name: client?.client_name?.trim() || 'Unnamed MCP client',
        host: hostOf(client?.metadata_url),
        can_write: keys.some((k) => (k.scopes ?? []).includes('mcp:write')),
        all_projects: allProjects,
        projects: picked.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })),
        keys: keys.map((k) => ({ id: k.id, prefix: k.key_prefix, label: k.label })),
        connected_at: keys.map((k) => k.created_at).sort()[0],
        last_used_at: lastUsed,
      }
    })
    connections.sort((a, b) => (b.last_used_at ?? b.connected_at).localeCompare(a.last_used_at ?? a.connected_at))
    return c.json({ ok: true, data: { connections } })
  })

  app.delete('/v1/admin/mcp/connections/:clientId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const clientId = (c.req.param('clientId') ?? '').toLowerCase()
    const gone = () =>
      c.json({ ok: false, error: { code: 'CONNECTION_NOT_FOUND', message: 'This app is already removed. Refresh the list.' } }, 404)
    if (!UUID_RE.test(clientId)) return gone()
    const db = getServiceClient()
    const nowIso = new Date().toISOString()

    const { links, error: linkErr } = await connectionKeyIds(db, userId, clientId)
    if (linkErr) return dbError(c, linkErr)
    const keysRes = await activeKeys(db, userId, [...(links.get(clientId) ?? [])])
    if (keysRes.error) return dbError(c, keysRes.error)
    const keys = keysRes.data ?? []
    if (keys.length === 0) return gone()

    const { data: clientRow, error: clientErr } = await db
      .from('mcp_oauth_clients')
      .select('client_id, client_name, metadata_url')
      .eq('client_id', clientId)
      .maybeSingle()
    if (clientErr) return dbError(c, clientErr)
    const usedByOthers = await clientUsedByOthers(db, userId, clientId, Date.parse(nowIso))
    // Deleted only when it is provably this user's alone: a failed read keeps it.
    const deleteRegistration = Boolean(clientRow) && !clientRow?.metadata_url && usedByOthers === false

    // 1. Audit first (ADR 0090): no removal without its rows.
    const entries = []
    for (const key of keys) {
      for (const projectId of await oauthKeyProjectIds(db, key)) {
        entries.push({
          projectId,
          actorId: userId,
          action: 'api_key.revoked' as const,
          resourceType: 'project_api_key',
          resourceId: key.id,
          metadata: {
            source: 'mcp_connection_remove',
            client_id: clientId,
            key_prefix: key.key_prefix ?? null,
            label: key.label ?? null,
            registration_deleted: deleteRegistration,
          },
        })
      }
    }
    if (entries.length > 0) {
      const refused = await requireAudit(c, db, entries)
      if (refused) return refused
    }

    // 2. Every key it minted stops working.
    const keyIds = keys.map((k) => k.id)
    const { error: revokeErr } = await db
      .from('project_api_keys')
      .update({ is_active: false, revoked_at: nowIso })
      .in('id', keyIds)
      .eq('is_active', true)
    if (revokeErr) return dbError(c, revokeErr)
    // 3. Its refresh tokens are spent: the next refresh answers invalid_grant.
    const { error: spendErr } = await db
      .from('mcp_oauth_refresh_tokens')
      .update({ used_at: nowIso, replacement_sealed: null })
      .eq('client_id', clientId)
      .eq('user_id', userId)
      .is('used_at', null)
    if (spendErr) return dbError(c, spendErr)
    // 4. An approval whose code was never exchanged can no longer hand out the key.
    const { error: scrubErr } = await db
      .from('mcp_oauth_requests')
      .update({ access_token_raw: null, refresh_token_raw: null })
      .eq('client_id', clientId)
      .eq('user_id', userId)
    if (scrubErr) return dbError(c, scrubErr)
    // 5. The registration, only when nobody else uses it.
    let registrationDeleted = false
    if (deleteRegistration) {
      const { error: delErr } = await db.from('mcp_oauth_clients').delete().eq('client_id', clientId).is('metadata_url', null)
      registrationDeleted = !delErr
    }

    return c.json({
      ok: true,
      data: {
        name: (clientRow?.client_name as string | null)?.trim() || 'Unnamed MCP client',
        removed_keys: keyIds.length,
        registration_deleted: registrationDeleted,
        shared: usedByOthers !== false,
      },
    })
  })
}
