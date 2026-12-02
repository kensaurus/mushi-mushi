/**
 * FILE: packages/server/supabase/functions/_shared/mcp-oauth-tokens.ts
 * PURPOSE: Short-lived access tokens and rotating refresh tokens for the
 *          hosted MCP OAuth flow (ADR 0097).
 *
 * An MCP OAuth connection is one `project_api_keys` row. The access token is
 * that row's `mushi_` key and is valid for ACCESS_TOKEN_TTL_SECONDS
 * (`expires_at`). A refresh rotates the row in place: a new key hash and
 * prefix, a new expiry, and a new single-use refresh token. The console keeps
 * showing one row per connection, and revoking that row ends the connection
 * (the next refresh finds it inactive).
 *
 * Refresh tokens are stored as SHA-256 only and are single use. Presenting a
 * used one again means it was copied, so the connection is revoked
 * (OAuth 2.1 section 4.3.1, refresh-token reuse detection) and every later
 * refresh gets invalid_grant.
 */
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** Access tokens (the rotated key) last one hour. */
export const ACCESS_TOKEN_TTL_SECONDS = 3600
/** Each refresh token lasts 30 days from issue (sliding: every refresh issues a new one). */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Refresh tokens are recognisable, so they are never mistaken for an API key. */
export const REFRESH_TOKEN_PREFIX = 'mushi_rt_'

export async function sha256hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** A new `mushi_` key: the same shape every minter uses (32 hex after the prefix). */
export function newAccessKey(): { raw: string; prefix: string } {
  const raw = `mushi_${crypto.randomUUID().replace(/-/g, '')}`
  return { raw, prefix: raw.slice(0, 12) }
}

export function newRefreshToken(): string {
  return `${REFRESH_TOKEN_PREFIX}${randomHex(32)}`
}

export function accessExpiresAtIso(nowMs: number): string {
  return new Date(nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString()
}

/** Seconds until `expiresAt`, at least 1 (RFC 6749 expires_in). */
export function expiresInSeconds(expiresAt: string | null | undefined, nowMs: number): number | undefined {
  if (!expiresAt) return undefined
  const ms = Date.parse(expiresAt) - nowMs
  if (!Number.isFinite(ms)) return undefined
  return Math.max(1, Math.floor(ms / 1000))
}

/** True when a key row's `expires_at` has passed. NULL / missing = never expires. */
export function apiKeyExpired(expiresAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) return false
  const t = Date.parse(expiresAt)
  return Number.isFinite(t) && t <= nowMs
}

/** Store a new refresh token for a connection; returns the raw token, or null when the insert failed. */
export async function issueRefreshToken(
  db: Db,
  opts: { apiKeyId: string; clientId: string; userId: string; resource: string | null; nowMs: number },
): Promise<string | null> {
  const raw = newRefreshToken()
  const { error } = await db.from('mcp_oauth_refresh_tokens').insert({
    token_hash: await sha256hex(raw),
    api_key_id: opts.apiKeyId,
    client_id: opts.clientId,
    user_id: opts.userId,
    resource: opts.resource,
    expires_at: new Date(opts.nowMs + REFRESH_TOKEN_TTL_MS).toISOString(),
  })
  return error ? null : raw
}

/**
 * End a connection: the key stops working at once (the api's 30 s key cache
 * aside) and no refresh token of it can be used again.
 */
export async function revokeOAuthConnection(db: Db, apiKeyId: string, nowMs: number): Promise<void> {
  const at = new Date(nowMs).toISOString()
  await db.from('project_api_keys').update({ is_active: false, revoked_at: at }).eq('id', apiKeyId).eq('is_active', true)
  await db.from('mcp_oauth_refresh_tokens').update({ used_at: at }).eq('api_key_id', apiKeyId).is('used_at', null)
}

export interface OAuthKeyRow {
  id: string
  is_active: boolean
  scopes: string[] | null
  project_id: string | null
  is_org_scoped?: boolean | null
  owner_user_id?: string | null
  allowed_project_ids?: string[] | null
}

export type RefreshOutcome =
  | { ok: true; accessToken: string; refreshToken: string; expiresIn: number; scopes: string[] }
  | { ok: false; error: 'invalid_grant' | 'server_error'; description: string; revoked?: boolean }
  | { ok: false; error: 'temporarily_unavailable'; description: string; retryAfterSeconds: number }

const KEY_COLUMNS = 'id, is_active, scopes, project_id, is_org_scoped, owner_user_id, allowed_project_ids'

/**
 * The refresh_token grant. `clientId` is the internal client uuid the caller
 * presented (already resolved from a CIMD URL). `stillAuthorized` re-checks
 * that the user who approved the connection may still hold it (a project key
 * needs owner or admin on that project); when it says no, the connection is
 * revoked; 'unknown' (a failed read) returns server_error and leaves the
 * token unspent.
 */
export async function rotateRefreshToken(
  db: Db,
  opts: {
    refreshToken: string
    clientId: string | null
    nowMs: number
    stillAuthorized: (key: OAuthKeyRow, userId: string) => Promise<boolean | 'unknown'>
    /** Per-user rate limit, applied once the token's user is known; null = under the limit. */
    rateLimit?: (userId: string) => Promise<{ retryAfterSeconds: number } | null>
  },
): Promise<RefreshOutcome> {
  const { refreshToken, clientId, nowMs } = opts
  const dead = (description: string, revoked = false): RefreshOutcome => ({ ok: false, error: 'invalid_grant', description, revoked })
  if (!refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) return dead('Unknown refresh token. Sign in again.')

  const tokenHash = await sha256hex(refreshToken)
  const { data: token } = await db
    .from('mcp_oauth_refresh_tokens')
    .select('token_hash, api_key_id, client_id, user_id, resource, expires_at, used_at')
    .eq('token_hash', tokenHash)
    .maybeSingle()
  if (!token) return dead('Unknown refresh token. Sign in again.')
  const limited = await opts.rateLimit?.(token.user_id as string)
  if (limited) {
    return { ok: false, error: 'temporarily_unavailable', description: 'Too many token requests. Slow down.', retryAfterSeconds: limited.retryAfterSeconds }
  }
  // A public client must present the client_id the token was issued to. A
  // mismatch is not proof of theft (it may be a different client entirely),
  // so it does not revoke.
  if (!clientId || String(token.client_id).toLowerCase() !== clientId.toLowerCase()) {
    return dead('client_id does not match the refresh token')
  }
  if (token.used_at) {
    await revokeOAuthConnection(db, token.api_key_id as string, nowMs)
    return dead('This refresh token was already used, so the connection was ended. Sign in again.', true)
  }
  if (Date.parse(token.expires_at as string) <= nowMs) return dead('The refresh token has expired. Sign in again.')

  // Who may still hold it, checked before the token is spent, so a failed
  // check leaves the token usable for a retry.
  const { data: keyData } = await db.from('project_api_keys').select(KEY_COLUMNS).eq('id', token.api_key_id).maybeSingle()
  const key = keyData as OAuthKeyRow | null
  if (!key || !key.is_active) return dead('This connection was revoked. Sign in again.')
  const authorized = await opts.stillAuthorized(key, token.user_id as string)
  if (authorized === 'unknown') return { ok: false, error: 'server_error', description: 'Could not check access; retry.' }
  if (!authorized) {
    await revokeOAuthConnection(db, key.id, nowMs)
    return dead('You no longer have access to what this connection was granted. Sign in again.', true)
  }

  // Single use: the UPDATE ... WHERE used_at IS NULL is the lock. Losing the
  // race means another request used this token first, which is reuse too.
  const { data: claimed } = await db
    .from('mcp_oauth_refresh_tokens')
    .update({ used_at: new Date(nowMs).toISOString() })
    .eq('token_hash', tokenHash)
    .is('used_at', null)
    .select('token_hash')
    .maybeSingle()
  if (!claimed) {
    await revokeOAuthConnection(db, key.id, nowMs)
    return dead('This refresh token was already used, so the connection was ended. Sign in again.', true)
  }

  const nextRefresh = await issueRefreshToken(db, {
    apiKeyId: key.id,
    clientId: token.client_id as string,
    userId: token.user_id as string,
    resource: (token.resource as string | null) ?? null,
    nowMs,
  })
  if (!nextRefresh) return { ok: false, error: 'server_error', description: 'Could not issue a refresh token; retry.' }

  const access = newAccessKey()
  const { data: rotated } = await db
    .from('project_api_keys')
    .update({ key_hash: await sha256hex(access.raw), key_prefix: access.prefix, expires_at: accessExpiresAtIso(nowMs) })
    .eq('id', key.id)
    .eq('is_active', true)
    .select('id')
    .maybeSingle()
  if (!rotated) {
    // Revoked between the read and the rotation.
    await db.from('mcp_oauth_refresh_tokens').delete().eq('token_hash', await sha256hex(nextRefresh))
    return dead('This connection was revoked. Sign in again.')
  }
  return { ok: true, accessToken: access.raw, refreshToken: nextRefresh, expiresIn: ACCESS_TOKEN_TTL_SECONDS, scopes: key.scopes ?? [] }
}
