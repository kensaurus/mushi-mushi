/**
 * FILE: packages/server/supabase/functions/api/routes/mcp-oauth.ts
 * PURPOSE: Real OAuth 2.1 authorization-code (+ PKCE) endpoints for the hosted
 *          MCP server, so MCP clients that speak the MCP auth spec — Claude
 *          Code's `/mcp` login, Cursor, VS Code — can connect without hand-
 *          copying an API key. The access token IS a normal project API key
 *          (label 'mcp-oauth'): validated by the same `project_api_keys`
 *          lookup as every other key and revocable from the console Keys page.
 *
 * ENDPOINTS:
 *   POST /v1/mcp-oauth/register   (public)  — RFC 7591 dynamic client registration
 *   GET  /v1/mcp-oauth/authorize  (public)  — validates + 302 to console consent page
 *   POST /v1/mcp-oauth/token      (public)  — code + PKCE verifier → project API key + refresh token;
 *                                             refresh_token → rotated key + new refresh token
 *   GET  /v1/mcp-oauth/request    (jwtAuth) — consent page reads the pending transaction
 *   POST /v1/mcp-oauth/approve    (jwtAuth) — user approves one project, all projects or a
 *                                             chosen set; mints the key, returns redirect
 *   POST /v1/mcp-oauth/deny       (jwtAuth) — returns error redirect for the client
 *
 * The mcp edge function's `${issuer}/oauth/*` endpoints delegate here (the
 * AS metadata advertises the mcp-function URLs; that function redirects
 * GET /oauth/authorize and proxies POST /oauth/register|token to these
 * routes) so the issuer never changes while the logic lives with the rest of
 * the Hono API surface.
 *
 * SECURITY:
 *   - PKCE S256 is mandatory; `plain` and missing challenges are rejected.
 *   - redirect_uri: https, loopback http (RFC 8252), or a private-use app
 *     scheme such as cursor:// that IDE clients register; javascript:, data:,
 *     file:, blob: and vbscript: are refused (isAllowedRedirectUri). Exact
 *     match against the registered URI, with the RFC 8252 §7.3 loopback-port
 *     allowance.
 *   - Authorization codes are 32 random bytes; only the SHA-256 is stored
 *     after issuance. Single-use with a short redelivery grace window
 *     (evaluateTokenDelivery — same semantics as the CLI device flow).
 *   - Approval requires a signed-in console user. Three kinds of grant
 *     (ADR 0026):
 *       access='project'  — a project key; owner/admin on that project only.
 *       access='account'  — an account key (is_org_scoped) reaching every
 *                           project the approver can reach, now or later.
 *       access='selected' — an account key limited to the chosen projects
 *                           (allowed_project_ids).
 *     An account key acts with the approver's real role in each project, so
 *     the minted key never exceeds the approver's access.
 *   - Access tokens last one hour; refresh tokens rotate and are single use,
 *     and reusing one ends the connection (_shared/mcp-oauth-tokens.ts).
 *   - Audit (ADR 0090): each refresh writes `api_key.refreshed` (one row per
 *     project the key reaches) before the key is rotated, and refuses when it
 *     cannot. A connection ended by a refresh (reuse, or the approver lost
 *     access) gets `api_key.revoked`; that row never holds back the revocation.
 *   - client_id may be an https URL serving a client metadata document
 *     (CIMD, _shared/mcp-oauth-cimd.ts), fetched under SSRF limits.
 *   - `resource` (RFC 8707), when sent, must name this MCP server.
 *   - Public endpoints are rate-limited via scoped_rate_limit_claim: per IP,
 *     except inside a hosted AI client's shared egress, where register and
 *     token are counted per client or user under a range ceiling
 *     (_shared/mcp-oauth-egress.ts).
 *   - Every authorization response (code or error redirect) carries `iss`
 *     (RFC 9207), the issuer of the URL the client discovered — see
 *     mcpOAuthIssuerForResource. The AS metadata advertises it.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { type AuditEntry, requireAudit } from '../../_shared/audit-required.ts'
import { log } from '../../_shared/logger.ts'
import { accessibleProjectIds, callerCanAccessProject, userCanAccessProject } from '../shared.ts'
import { asRead } from '../../_shared/request-write-scope.ts'
import { viewerOnly } from '../viewer-gate.ts'
import { claimIpRateLimit, extractClientIp } from './cli-auth.ts'
import {
  type OAuthRateClaim,
  oauthRateClaims,
  oauthSubjectClaimFor,
} from '../../_shared/mcp-oauth-egress.ts'
import { verifiedClientIp } from '../../_shared/edge-proxy.ts'
import {
  accessExpiresAtIso,
  expiresInSeconds,
  issueRefreshToken,
  type OAuthKeyRow,
  type OAuthRevocation,
  rotateRefreshToken,
} from '../../_shared/mcp-oauth-tokens.ts'
import { isCimdClientId, lookupClientUuid, resolveCimdClient } from '../../_shared/mcp-oauth-cimd.ts'
import { evaluateTokenDelivery } from '../../_shared/cli-auth-helpers.ts'
import {
  appendRedirectParams,
  approvedKeyScopes,
  grantedScopeString,
  resourceAsksReadOnly,
  isAllowedRedirectUri,
  mapOAuthScopeToKeyScopes,
  readOAuthParams,
  verifyPkceS256,
} from '../../_shared/mcp-oauth-helpers.ts'
import { isOwnMcpResource, isReadOnlyResource, mcpOAuthIssuerForResource, normalizeResource } from '../../_shared/mcp-oauth-metadata.ts'
import { consolePageUrl } from '../../_shared/console-page-url.ts'
import { oauthKeyProjectIds } from '../../_shared/mcp-oauth-key-reach.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Most projects one "selected projects" grant may name (matches the DB CHECK). */
export const MAX_SELECTED_PROJECTS = 200

export type McpOAuthAccess = 'project' | 'account' | 'selected'

export type ApproveRequest =
  | ({ ok: true; txn: string; access: 'project'; projectId: string } & ApproveWrite)
  | ({ ok: true; txn: string; access: 'account' } & ApproveWrite)
  | ({ ok: true; txn: string; access: 'selected'; projectIds: string[] } & ApproveWrite)
  | { ok: false; message: string }

/** `allow_write`: the approver ticked "also allow changes". Absent on consoles before ADR 0097's opt-in. */
type ApproveWrite = { allowWrite?: boolean }

/**
 * Parse POST /approve. `access` defaults to 'project' when only `project_id`
 * is sent, so a console built before account grants keeps working.
 */
export function parseApproveRequest(body: unknown): ApproveRequest {
  const b = (body && typeof body === 'object' ? body : {}) as {
    txn?: unknown
    access?: unknown
    project_id?: unknown
    project_ids?: unknown
    allow_write?: unknown
  }
  const txn = typeof b.txn === 'string' ? b.txn.trim() : ''
  if (!UUID_RE.test(txn)) return { ok: false, message: 'txn must be a UUID' }
  if (b.allow_write !== undefined && typeof b.allow_write !== 'boolean') return { ok: false, message: 'allow_write must be true or false' }
  const write: ApproveWrite = typeof b.allow_write === 'boolean' ? { allowWrite: b.allow_write } : {}
  const access = b.access === undefined ? 'project' : b.access
  if (access === 'project') {
    const projectId = typeof b.project_id === 'string' ? b.project_id.trim() : ''
    if (!UUID_RE.test(projectId)) return { ok: false, message: 'project_id must be a UUID' }
    return { ok: true, txn, access, projectId, ...write }
  }
  if (access === 'account') return { ok: true, txn, access, ...write }
  if (access === 'selected') {
    const raw: unknown[] = Array.isArray(b.project_ids) ? b.project_ids : []
    if (raw.length === 0 || raw.some((v) => typeof v !== 'string')) {
      return { ok: false, message: 'project_ids must be a non-empty list of project UUIDs' }
    }
    const ids = [...new Set((raw as string[]).map((v) => v.trim().toLowerCase()))]
    if (ids.length > MAX_SELECTED_PROJECTS) {
      return { ok: false, message: `Select at most ${MAX_SELECTED_PROJECTS} projects, or choose all projects` }
    }
    if (!ids.every((id) => UUID_RE.test(id))) return { ok: false, message: 'project_ids must all be UUIDs' }
    return { ok: true, txn, access, projectIds: ids, ...write }
  }
  return { ok: false, message: "access must be 'project', 'account' or 'selected'" }
}

/** An account key carries only agent scopes: account keys cannot ingest reports (apiKeyAuth refuses them). */
export function accountKeyScopes(keyScopes: readonly string[]): string[] {
  const agent = keyScopes.filter((s) => s === 'mcp:read' || s === 'mcp:write')
  return agent.length > 0 ? agent : ['mcp:read']
}

async function sha256hex(value: string): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** RFC 6749 §5.2 error body. */
function oauthError(error: string, description: string): { error: string; error_description: string } {
  return { error, error_description: description }
}

/**
 * Exact redirect_uri match, plus the RFC 8252 §7.3 allowance: for loopback
 * hosts the PORT may differ from the registered URI (native apps bind an
 * ephemeral port per session), but scheme, host, and path must still match.
 */
export function redirectUriMatches(registered: string, presented: string): boolean {
  if (registered === presented) return true
  let a: URL, b: URL
  try {
    a = new URL(registered)
    b = new URL(presented)
  } catch {
    return false
  }
  const loopback = (u: URL) => u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1'
  return (
    a.protocol === 'http:' && b.protocol === 'http:' &&
    loopback(a) && loopback(b) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname
  )
}

function consentPageUrl(txnId: string): string {
  return consolePageUrl(`mcp-auth?txn=${txnId}`)
}

/**
 * The caller's IP for register/token. Those arrive through the mcp function's
 * proxy, where cf-connecting-ip is the proxy's own address; the proxy
 * forwards the caller's IP with an HMAC, trusted only when it verifies.
 */
async function oauthCallerIp(c: { req: { header: (name: string) => string | undefined } }): Promise<string> {
  const forwarded = await verifiedClientIp((n) => c.req.header(n), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  return forwarded ?? extractClientIp(c as never)
}

/** Claim each bucket in turn; the first miss wins. */
async function claimOAuthRate(
  db: ReturnType<typeof getServiceClient>,
  claims: readonly (OAuthRateClaim | null)[],
  window: string,
): Promise<{ retryAfterSeconds: number } | null> {
  for (const claim of claims) {
    if (!claim) continue
    const miss = await claimIpRateLimit(db, claim.key, claim.scope, claim.maxPerWindow, window)
    if (miss) return miss
  }
  return null
}

/** True when an RFC 8707 resource is absent or names this MCP server. */
function resourceAccepted(resource: string | null | undefined, requestUrl: string): boolean {
  return !resource || isOwnMcpResource(resource, new URL(requestUrl).origin)
}

export function registerMcpOauthRoutes(app: Hono<{ Variables: Variables }>): void {
  // ─── RFC 7591 dynamic client registration ─────────────────────────────────
  // POST /v1/mcp-oauth/register  (public)
  // Public clients only (token_endpoint_auth_method 'none'); PKCE carries the
  // proof-of-possession, so no client_secret is issued.
  app.post('/v1/mcp-oauth/register', async (c) => {
    const db = getServiceClient()
    const ip = await oauthCallerIp(c)
    const body = (await c.req.json().catch(() => ({}))) as {
      redirect_uris?: unknown
      client_name?: unknown
    }
    const redirectUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === 'string')
      : []
    // Per IP; inside a hosted AI client's shared egress, the range ceiling
    // only: every Claude user registers the same name and redirect URI, so
    // no per-client key can tell them apart (CIMD clients skip this endpoint).
    const rateMiss = await claimOAuthRate(db, oauthRateClaims(ip, 'mcp_oauth_register', 20), '10 minutes')
    if (rateMiss) {
      c.header('Retry-After', String(rateMiss.retryAfterSeconds))
      return c.json(oauthError('temporarily_unavailable', 'Too many registrations from this network. Try again shortly.'), 429)
    }

    if (redirectUris.length === 0 || redirectUris.length > 10) {
      return c.json(oauthError('invalid_redirect_uri', 'redirect_uris must contain 1–10 URIs'), 400)
    }
    for (const uri of redirectUris) {
      if (uri.length > 2000 || !isAllowedRedirectUri(uri)) {
        return c.json(
          oauthError('invalid_redirect_uri', `Not an acceptable redirect URI (https, loopback http, or a custom app scheme required): ${uri.slice(0, 200)}`),
          400,
        )
      }
    }
    const clientName =
      typeof body.client_name === 'string' && body.client_name.trim()
        ? body.client_name.trim().slice(0, 128)
        : null

    const { data, error } = await db
      .from('mcp_oauth_clients')
      .insert({ client_name: clientName, redirect_uris: redirectUris })
      .select('client_id, created_at')
      .single()
    if (error || !data) {
      return c.json(oauthError('server_error', 'Could not register client'), 500)
    }

    return c.json(
      {
        client_id: data.client_id,
        client_name: clientName ?? undefined,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        client_id_issued_at: Math.floor(new Date(data.created_at).getTime() / 1000),
      },
      201,
    )
  })

  // ─── Authorization endpoint ───────────────────────────────────────────────
  // GET /v1/mcp-oauth/authorize  (public — the user's browser lands here)
  // Validates the request and 302s to the console consent page. Per RFC 6749
  // §4.1.2.1 an invalid client_id/redirect_uri gets a 400 (NEVER a redirect —
  // that would make us an open redirector); other errors redirect back to the
  // client with ?error=.
  app.get('/v1/mcp-oauth/authorize', async (c) => {
    const db = getServiceClient()
    // The user's own browser lands here, so the limit stays per IP.
    const ip = extractClientIp(c)
    const rateMiss = await claimIpRateLimit(db, ip, 'mcp_oauth_authorize', 30, '10 minutes')
    if (rateMiss) {
      c.header('Retry-After', String(rateMiss.retryAfterSeconds))
      return c.json(oauthError('temporarily_unavailable', 'Too many authorization attempts. Try again shortly.'), 429)
    }

    const q = (name: string) => (c.req.query(name) ?? '').trim()
    const clientId = q('client_id')
    const redirectUri = q('redirect_uri')

    // A registered uuid, or an https URL serving a client metadata document
    // (CIMD): the document's redirect_uris are the registered ones.
    let client: { client_id: string; redirect_uris: string[] } | null = null
    if (isCimdClientId(clientId)) {
      const resolved = await resolveCimdClient(db, clientId, Date.now())
      if (!resolved.ok) {
        return c.json(oauthError('invalid_client', `client_id metadata document refused: ${resolved.reason}`), 400)
      }
      client = { client_id: resolved.value.clientId, redirect_uris: resolved.value.redirectUris }
    } else if (UUID_RE.test(clientId)) {
      const { data } = await db
        .from('mcp_oauth_clients')
        .select('client_id, client_name, redirect_uris')
        .eq('client_id', clientId)
        .maybeSingle()
      client = data as typeof client
    }
    if (!client) {
      return c.json(oauthError('invalid_client', 'Unknown client_id. Register first (POST /oauth/register) or use an https client metadata document URL.'), 400)
    }
    if (!redirectUri || !client.redirect_uris.some((r) => redirectUriMatches(r, redirectUri))) {
      return c.json(oauthError('invalid_redirect_uri', 'redirect_uri does not match a registered URI for this client'), 400)
    }

    // From here on the redirect_uri is trusted — report errors to the client.
    const state = q('state') || null
    const iss = mcpOAuthIssuerForResource(q('resource') || null, new URL(c.req.url).origin)
    const fail = (error: string, description: string) =>
      c.redirect(appendRedirectParams(redirectUri, { error, error_description: description, state, iss }), 302)

    if (q('response_type') !== 'code') {
      return fail('unsupported_response_type', 'Only response_type=code is supported')
    }
    const codeChallenge = q('code_challenge')
    const method = q('code_challenge_method') || 'S256'
    if (!codeChallenge || method !== 'S256') {
      return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required')
    }
    // RFC 8707: tokens are issued only for this MCP server.
    if (!resourceAccepted(q('resource') || null, c.req.url)) {
      return fail('invalid_target', "resource must be this server's MCP endpoint")
    }

    const { data: txn, error: insertErr } = await db
      .from('mcp_oauth_requests')
      .insert({
        client_id: client.client_id,
        redirect_uri: redirectUri,
        state,
        scope: q('scope') || null,
        resource: q('resource') || null,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        ip_hint: ip === 'unknown' ? null : ip,
      })
      .select('id')
      .single()
    if (insertErr || !txn) {
      return fail('server_error', 'Could not start the authorization request')
    }

    return c.redirect(consentPageUrl(txn.id), 302)
  })

  // ─── Consent page: read the pending transaction ───────────────────────────
  // GET /v1/mcp-oauth/request?txn=<uuid>  (jwtAuth)
  app.get('/v1/mcp-oauth/request', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const txn = (c.req.query('txn') ?? '').trim()
    if (!UUID_RE.test(txn)) {
      return c.json({ ok: false, error: { code: 'INVALID_TXN', message: 'txn must be a UUID' } }, 400)
    }
    const db = getServiceClient()
    // Bind the pending transaction to the first authenticated viewer — the
    // console user who followed the /authorize 302 into their own logged-in
    // session. Without this, any signed-in user who learns/guesses the txn
    // UUID could read the client name, scope, and redirect host (info leak) or
    // deny it (DoS). The claim only fires while pending + unclaimed; once bound,
    // only that user may read, approve, or deny it.
    await db
      .from('mcp_oauth_requests')
      .update({ user_id: userId })
      .eq('id', txn)
      .eq('status', 'pending')
      .is('user_id', null)
    const { data: row } = await db
      .from('mcp_oauth_requests')
      .select('id, status, scope, resource, redirect_uri, expires_at, user_id, token_claimed_at, mcp_oauth_clients ( client_name, metadata_url )')
      .eq('id', txn)
      .maybeSingle()
    if (!row) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No authorization request found — it may have expired.' } }, 404)
    }
    // Bound to a different console user (lost the claim race, or someone else's
    // transaction). Return the same NOT_FOUND as a missing txn — never confirm
    // that another user's transaction exists.
    if (row.user_id && row.user_id !== userId) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No authorization request found — it may have expired.' } }, 404)
    }
    const expired = row.status === 'pending' && new Date(row.expires_at) < new Date()
    type ClientJoin = { client_name: string | null; metadata_url?: string | null }
    const clientJoin = row.mcp_oauth_clients as ClientJoin | ClientJoin[] | null
    const clientRow = Array.isArray(clientJoin) ? clientJoin[0] : clientJoin
    const clientName = clientRow?.client_name
    // A CIMD client's name is self-asserted; the host serving its document is
    // the identity the consent page shows next to it.
    const clientIdHost = (() => {
      if (!clientRow?.metadata_url) return null
      try { return new URL(clientRow.metadata_url).host } catch { return null }
    })()
    return c.json({
      ok: true,
      data: {
        status: expired ? 'expired' : row.status,
        // Approved but never collected: the browser could not hand the code
        // back to the client (its local callback was not listening). The
        // consent page says so instead of a bare "already handled".
        token_delivered: Boolean(row.token_claimed_at),
        client_name: clientName ?? 'Unnamed MCP client',
        client_id_host: clientIdHost,
        scope: row.scope,
        granted_key_scopes: mapOAuthScopeToKeyScopes(isReadOnlyResource(row.resource as string | null) ? null : row.scope),
        // ADR 0097: write is an opt-in the consent page offers only when asked
        // for, unticked for a read-only (chat) URL, which also starts on one
        // project.
        // The /read-only address never offers it.
        write_requested: !isReadOnlyResource(row.resource as string | null) && mapOAuthScopeToKeyScopes(row.scope).includes('mcp:write'),
        read_only_url: isReadOnlyResource(row.resource as string | null) || resourceAsksReadOnly(row.resource as string | null),
        redirect_host: (() => {
          try { return new URL(row.redirect_uri).host || row.redirect_uri } catch { return row.redirect_uri }
        })(),
        expires_at: row.expires_at,
      },
    })
  })

  // ─── Approve ──────────────────────────────────────────────────────────────
  // POST /v1/mcp-oauth/approve  (jwtAuth)
  // Body: { txn: uuid, project_id: uuid }
  // Mints a project API key scoped from the requested OAuth scope, stamps the
  // authorization code, and hands the consent page the client redirect.
  app.post('/v1/mcp-oauth/approve', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const parsed = parseApproveRequest(await c.req.json().catch(() => ({})))
    if (!parsed.ok) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.message } }, 400)
    }
    const txn = parsed.txn

    const db = getServiceClient()
    const { data: row } = await db
      .from('mcp_oauth_requests')
      .select('id, client_id, status, scope, redirect_uri, state, resource, expires_at, user_id')
      .eq('id', txn)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle()
    if (!row) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'No pending authorization request — it may have expired. Retry the connection from your MCP client.' } },
        404,
      )
    }
    // The transaction is bound to the first authenticated viewer (see
    // GET /request). Only that user may approve it — a different signed-in user
    // must never be able to approve a consent flow they did not initiate.
    if (row.user_id && row.user_id !== userId) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'No pending authorization request — it may have expired. Retry the connection from your MCP client.' } },
        404,
      )
    }

    // Which projects the key reaches. A project key acts as that project's
    // owner, so minting one is owner/admin-only (same gate as POST
    // /v1/admin/projects/:id/keys). An account key acts with the approver's
    // real role in each project, so any project they can reach may be granted.
    let projectId: string | null = null
    let allowedProjectIds: string[] | null = null
    let auditProjectIds: string[]
    if (parsed.access === 'project') {
      projectId = parsed.projectId
      const access = await callerCanAccessProject(c, db, userId, projectId)
      if (!access.allowed) {
        return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
      }
      if (access.role !== 'owner' && access.role !== 'admin') {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Owner or admin access required to connect an MCP client to this project' } }, 403)
      }
      auditProjectIds = [projectId]
    } else {
      // Every app the key will read, viewer apps included (asRead: this POST must not drop them).
      const reachable = await asRead(() => accessibleProjectIds(db, userId, { strict: true }))
      if (reachable.length === 0) {
        return c.json({ ok: false, error: { code: 'NO_PROJECTS', message: 'Create a project before connecting an MCP client.' } }, 400)
      }
      if (parsed.access === 'selected') {
        const reachableSet = new Set(reachable)
        if (!parsed.projectIds.every((id) => reachableSet.has(id))) {
          return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'One of the selected projects was not found' } }, 404)
        }
        allowedProjectIds = parsed.projectIds
        auditProjectIds = parsed.projectIds
      } else {
        auditProjectIds = reachable
      }
    }

    // A key signed in for /read-only is read only everywhere, whatever was asked or ticked.
    const oauthKeyScopes = approvedKeyScopes(row.scope, isReadOnlyResource(row.resource) ? false : parsed.allowWrite)
    let keyScopes = projectId ? oauthKeyScopes : accountKeyScopes(oauthKeyScopes)
    // Review r5: a viewer on every app it reaches gets a read key only.
    if (!projectId && (await viewerOnly(db, userId, auditProjectIds))) keyScopes = keyScopes.filter((s) => s === 'mcp:read')
    const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`
    const prefix = rawKey.slice(0, 12)
    const keyHash = await sha256hex(rawKey)
    const keyId = crypto.randomUUID()
    const label = parsed.access === 'project' ? 'mcp-oauth' : `mcp-oauth-${parsed.access}`

    // Audit first (ADR 0090): one row per project the key reaches, so each
    // project's trail shows the connection, all written before the key exists.
    const refused = await requireAudit(c, db, auditProjectIds.map((auditProjectId) => ({
      projectId: auditProjectId,
      actorId: userId,
      action: 'api_key.created' as const,
      resourceType: 'project_api_key',
      resourceId: keyId,
      metadata: { source: 'mcp_oauth_automint', access: parsed.access, scopes: keyScopes, key_prefix: prefix, oauth_txn: row.id },
      actorType: 'console',
    })))
    if (refused) return refused

    // One hour from approval; the token exchange restarts the hour.
    const expiresAt = accessExpiresAtIso(Date.now())
    const { error: keyErr } = await db.from('project_api_keys').insert(
      projectId
        ? {
          id: keyId,
          project_id: projectId,
          key_hash: keyHash,
          key_prefix: prefix,
          label,
          scopes: keyScopes,
          is_active: true,
          expires_at: expiresAt,
          created_by: userId,
        }
        : {
          id: keyId,
          key_hash: keyHash,
          key_prefix: prefix,
          label,
          scopes: keyScopes,
          is_active: true,
          is_org_scoped: true,
          owner_user_id: userId,
          allowed_project_ids: allowedProjectIds,
          expires_at: expiresAt,
        },
    )
    if (keyErr) {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: keyErr.message } }, 500)
    }
    const refreshToken = await issueRefreshToken(db, {
      apiKeyId: keyId,
      clientId: row.client_id as string,
      userId,
      resource: row.resource ?? null,
      nowMs: Date.now(),
    })
    if (!refreshToken) {
      await db.from('project_api_keys').delete().eq('id', keyId)
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Could not issue a refresh token' } }, 500)
    }

    // Authorization code: 32 random bytes → 64-char hex; store only the hash.
    const codeBytes = new Uint8Array(32)
    crypto.getRandomValues(codeBytes)
    const code = Array.from(codeBytes).map((b) => b.toString(16).padStart(2, '0')).join('')
    const codeHash = await sha256hex(code)

    // `.eq('status','pending')` makes the UPDATE the lock — a concurrent
    // double-approve of the same transaction loses the race and 409s instead
    // of minting a second code for the same txn.
    const { data: updated, error: updateErr } = await db
      .from('mcp_oauth_requests')
      .update({
        status: 'approved',
        user_id: userId,
        project_id: projectId,
        api_key_id: keyId,
        code_hash: codeHash,
        access_token_raw: rawKey,
        refresh_token_raw: refreshToken,
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (updateErr || !updated) {
      // Roll the orphaned key back — nothing can ever exchange a code for it.
      await db.from('project_api_keys').delete().eq('id', keyId)
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'This request was already handled. Retry the connection from your MCP client.' } }, 409)
    }

    try {
      log.info('mcp_oauth.approved', {
        actor_id: userId,
        txn: row.id,
        access: parsed.access,
        project_id: projectId,
        project_count: auditProjectIds.length,
        key_prefix: prefix,
      })
    } catch { /* logging must never block approval */ }

    return c.json({
      ok: true,
      data: {
        redirect_to: appendRedirectParams(row.redirect_uri, {
          code,
          state: row.state,
          iss: mcpOAuthIssuerForResource(row.resource, new URL(c.req.url).origin),
        }),
      },
    })
  })

  // ─── Deny ─────────────────────────────────────────────────────────────────
  // POST /v1/mcp-oauth/deny  (jwtAuth)  Body: { txn: uuid }
  app.post('/v1/mcp-oauth/deny', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => ({}))) as { txn?: string }
    const txn = typeof body.txn === 'string' ? body.txn.trim() : ''
    if (!UUID_RE.test(txn)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'txn must be a UUID' } }, 400)
    }
    const db = getServiceClient()
    // Only the console user the transaction is bound to (via GET /request) may
    // deny it. The `.eq('user_id', userId)` clause makes this the authorization
    // check: without it, any signed-in user could deny any pending transaction
    // by UUID and break other users' logins (DoS).
    const { data: row } = await db
      .from('mcp_oauth_requests')
      .update({ status: 'denied' })
      .eq('id', txn)
      .eq('status', 'pending')
      .eq('user_id', userId)
      .select('redirect_uri, state, resource')
      .maybeSingle()
    if (!row) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No pending request for that transaction' } }, 404)
    }
    return c.json({
      ok: true,
      data: {
        redirect_to: appendRedirectParams(row.redirect_uri, {
          error: 'access_denied',
          error_description: 'The user denied the request',
          state: row.state,
          iss: mcpOAuthIssuerForResource(row.resource, new URL(c.req.url).origin),
        }),
      },
    })
  })

  // ─── Token endpoint ───────────────────────────────────────────────────────
  // POST /v1/mcp-oauth/token  (public)
  //   grant_type=authorization_code + code + code_verifier (+ client_id)
  //     → the connection's key as access_token (one hour) + a refresh token.
  //   grant_type=refresh_token + refresh_token + client_id
  //     → the same connection's key rotated (new value, one more hour) + a
  //       new refresh token. The old refresh token is spent; presenting it
  //       again ends the connection (ADR 0097).
  // Form-urlencoded per RFC 6749; JSON is accepted too (readOAuthParams).
  app.post('/v1/mcp-oauth/token', async (c) => {
    const db = getServiceClient()
    const ip = await oauthCallerIp(c)
    const tooMany = (retryAfterSeconds: number) => {
      c.header('Retry-After', String(retryAfterSeconds))
      return c.json(oauthError('temporarily_unavailable', 'Too many token requests — slow down.'), 429)
    }
    // Per IP; inside a hosted AI client's shared egress, the range ceiling
    // here and the user's own budget once the grant names the user.
    const rateMiss = await claimOAuthRate(db, oauthRateClaims(ip, 'mcp_oauth_token', 40), '1 minute')
    if (rateMiss) return tooMany(rateMiss.retryAfterSeconds)

    const params = await readOAuthParams(c.req.raw)
    const grantType = params.get('grant_type') ?? ''
    const presentedClientId = (params.get('client_id') ?? '').trim()
    const resource = (params.get('resource') ?? '').trim()
    if (resource && !resourceAccepted(resource, c.req.url)) {
      return c.json(oauthError('invalid_target', "resource must be this server's MCP endpoint"), 400)
    }
    const noStore = () => {
      c.header('Cache-Control', 'no-store')
      c.header('Pragma', 'no-cache')
    }

    if (grantType === 'refresh_token') {
      const refreshToken = (params.get('refresh_token') ?? '').trim()
      if (!refreshToken) return c.json(oauthError('invalid_request', 'refresh_token is required'), 400)
      const clientUuid = presentedClientId ? await lookupClientUuid(db, presentedClientId) : null
      const outcome = await rotateRefreshToken(db, {
        refreshToken,
        clientId: clientUuid,
        nowMs: Date.now(),
        stillAuthorized: (key, userId) => connectionStillAuthorized(db, key, userId),
        rateLimit: (userId) => claimOAuthRate(db, [oauthSubjectClaimFor(ip, 'mcp_oauth_token', 40, userId)], '1 minute'),
        // ADR 0090: the rotation's row first; no row, no rotation.
        beforeRotate: async (key, rotation) => {
          const projectIds = await oauthKeyProjectIds(db, key)
          const refused = await requireAudit(c, db, projectIds.map((projectId) => ({
            projectId,
            actorId: rotation.userId,
            action: 'api_key.refreshed' as const,
            resourceType: 'project_api_key',
            resourceId: key.id,
            metadata: { source: 'mcp_oauth_refresh', client_id: rotation.clientId, key_prefix: rotation.nextKeyPrefix },
            actorType: 'api_key',
          })))
          return refused === null
        },
      })
      if (!outcome.ok) {
        if (outcome.error === 'temporarily_unavailable') return tooMany(outcome.retryAfterSeconds)
        if (outcome.error === 'server_error') return c.json(oauthError('server_error', outcome.description), 500)
        if (outcome.revoked) {
          try {
            log.warn('mcp_oauth.connection_revoked_on_refresh', { reason: outcome.revoked.reason, key_id: outcome.revoked.key.id })
          } catch { /* logging must never block the response */ }
          await recordRefreshRevocation(c, db, outcome.revoked)
        }
        return c.json(oauthError('invalid_grant', outcome.description), 400)
      }
      if (outcome.grace) {
        try {
          log.info('mcp_oauth.refresh_grace_hit', { client_id: clientUuid })
        } catch { /* logging must never block the response */ }
      }
      noStore()
      return c.json({
        access_token: outcome.accessToken,
        token_type: 'Bearer',
        expires_in: outcome.expiresIn,
        refresh_token: outcome.refreshToken,
        scope: grantedScopeString(outcome.scopes),
      })
    }

    if (grantType !== 'authorization_code') {
      return c.json(oauthError('unsupported_grant_type', 'Supported grant types: authorization_code, refresh_token'), 400)
    }
    const code = (params.get('code') ?? '').trim()
    const codeVerifier = (params.get('code_verifier') ?? '').trim()
    const redirectUri = (params.get('redirect_uri') ?? '').trim()
    if (!code || !codeVerifier) {
      return c.json(oauthError('invalid_request', 'code and code_verifier are required'), 400)
    }

    const codeHash = await sha256hex(code)
    const { data: row } = await db
      .from('mcp_oauth_requests')
      .select('id, client_id, user_id, redirect_uri, scope, resource, code_challenge, access_token_raw, refresh_token_raw, token_claimed_at, expires_at, status, api_key_id')
      .eq('code_hash', codeHash)
      .eq('status', 'approved')
      .maybeSingle()
    if (!row) {
      return c.json(oauthError('invalid_grant', 'Unknown or already-used authorization code'), 400)
    }
    const userMiss = await claimOAuthRate(db, [oauthSubjectClaimFor(ip, 'mcp_oauth_token', 40, String(row.user_id ?? row.id))], '1 minute')
    if (userMiss) return tooMany(userMiss.retryAfterSeconds)
    if (new Date(row.expires_at) < new Date()) {
      return c.json(oauthError('invalid_grant', 'The authorization code has expired — restart the connection from your MCP client'), 400)
    }
    // Public client binding: the token request must present the same
    // client_id the code was issued to (OAuth 2.1 §4.1.3), and the same
    // redirect_uri when one is echoed. A CIMD client presents its URL.
    const clientUuid = presentedClientId ? await lookupClientUuid(db, presentedClientId) : null
    if (!clientUuid || clientUuid !== String(row.client_id).toLowerCase()) {
      return c.json(oauthError('invalid_grant', 'client_id does not match the authorization request'), 400)
    }
    if (redirectUri && redirectUri !== row.redirect_uri) {
      return c.json(oauthError('invalid_grant', 'redirect_uri does not match the authorization request'), 400)
    }
    // RFC 8707: a resource at the token endpoint must be the one authorized.
    if (resource && row.resource && normalizeResource(resource) !== normalizeResource(row.resource)) {
      return c.json(oauthError('invalid_target', 'resource does not match the authorization request'), 400)
    }
    if (!(await verifyPkceS256(codeVerifier, row.code_challenge))) {
      return c.json(oauthError('invalid_grant', 'PKCE verification failed'), 400)
    }

    const delivery = evaluateTokenDelivery(
      { cli_token_raw: row.access_token_raw, cli_token_claimed_at: row.token_claimed_at },
      Date.now(),
    )
    if (delivery.action === 'invalid_grant') {
      if (delivery.reason === 'grace_elapsed' && (row.access_token_raw || row.refresh_token_raw)) {
        await db.from('mcp_oauth_requests').update({ access_token_raw: null, refresh_token_raw: null } as never).eq('id', row.id)
      }
      return c.json(oauthError('invalid_grant', 'The authorization code was already exchanged — restart the connection from your MCP client'), 400)
    }
    if (delivery.firstClaim) {
      const { error: claimError } = await db
        .from('mcp_oauth_requests')
        .update({ token_claimed_at: new Date().toISOString() } as never)
        .eq('id', row.id)
        .is('token_claimed_at', null)
      if (claimError) {
        return c.json(oauthError('server_error', 'Could not claim the token; please retry.'), 500)
      }
    }

    // Report the scopes the minted key actually carries: an account key drops
    // report:write (account keys cannot ingest). The first exchange restarts
    // the key's hour.
    let keyScopes = mapOAuthScopeToKeyScopes(row.scope)
    let expiresIn: number | undefined
    if (row.api_key_id) {
      const nowMs = Date.now()
      if (delivery.firstClaim) {
        await db.from('project_api_keys').update({ expires_at: accessExpiresAtIso(nowMs) }).eq('id', row.api_key_id)
      }
      const { data: key } = await db.from('project_api_keys').select('scopes, expires_at').eq('id', row.api_key_id).maybeSingle()
      if (Array.isArray(key?.scopes) && key.scopes.length > 0) keyScopes = key.scopes as string[]
      expiresIn = expiresInSeconds(key?.expires_at as string | null | undefined, nowMs)
    }

    noStore()
    return c.json({
      access_token: row.access_token_raw,
      token_type: 'Bearer',
      ...(expiresIn ? { expires_in: expiresIn } : {}),
      ...(row.refresh_token_raw ? { refresh_token: row.refresh_token_raw } : {}),
      scope: grantedScopeString(keyScopes),
    })
  })
}

/**
 * The audit row for a connection a refresh ended. Written after the
 * revocation on purpose: ending a connection that leaked must never wait on
 * the audit log. A failed write is already logged and sent to Sentry by
 * requireAudit, so it is only swallowed here.
 */
async function recordRefreshRevocation(
  c: Parameters<typeof requireAudit>[0],
  db: ReturnType<typeof getServiceClient>,
  revoked: OAuthRevocation,
): Promise<void> {
  try {
    const projectIds = await oauthKeyProjectIds(db, revoked.key)
    const entries: AuditEntry[] = projectIds.map((projectId) => ({
      projectId,
      actorId: revoked.userId,
      action: 'api_key.revoked',
      resourceType: 'project_api_key',
      resourceId: revoked.key.id,
      metadata: {
        source: revoked.reason === 'refresh_reuse' ? 'mcp_oauth_refresh_reuse' : 'mcp_oauth_access_lost',
        client_id: revoked.clientId,
      },
      actorType: 'system',
    }))
    await requireAudit(c, db, entries)
  } catch (err) {
    try {
      log.error('mcp_oauth.revoke_audit_failed', { key_id: revoked.key.id, err: err instanceof Error ? err.message : String(err) })
    } catch { /* logging must never block the response */ }
  }
}

/**
 * Whether the user who approved a connection may still hold it: a project key
 * acts as that project's owner, so it needs owner or admin there still. An
 * account key acts with the user's real role in each project on every call,
 * so only its owner is checked. 'unknown' when the check could not be read.
 */
async function connectionStillAuthorized(
  db: ReturnType<typeof getServiceClient>,
  key: OAuthKeyRow,
  userId: string,
): Promise<boolean | 'unknown'> {
  try {
    if (key.project_id) {
      const access = await userCanAccessProject(db, userId, key.project_id)
      return access.allowed && (access.role === 'owner' || access.role === 'admin')
    }
    return !key.owner_user_id || key.owner_user_id === userId
  } catch {
    return 'unknown'
  }
}
