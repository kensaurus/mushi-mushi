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
 * refresh gets invalid_grant. A connection that was already ended (in the
 * console, or by an earlier reuse) is just "revoked": no second revocation.
 *
 * Audit (ADR 0090): the caller's `beforeRotate` writes the rotation's audit
 * row before the token is spent; when it cannot, nothing changes and the token
 * stays usable. A revocation made here is reported in the outcome (`revoked`)
 * so the caller can record it; the revocation itself never waits on that row.
 *
 * One exception, the refresh grace: a client that sends the same refresh
 * token twice within REFRESH_GRACE_MS (two tabs, a retried request whose
 * answer was lost) gets back the very pair the first request issued, as long
 * as that pair has not been used. Nothing new is issued. The pair is kept on
 * the spent token's row, sealed with a key derived from the spent token's raw
 * value, which only the client holds.
 */
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** Access tokens (the rotated key) last one hour. */
export const ACCESS_TOKEN_TTL_SECONDS = 3600
/** Each refresh token lasts 30 days from issue (sliding: every refresh issues a new one). */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Refresh tokens are recognisable, so they are never mistaken for an API key. */
export const REFRESH_TOKEN_PREFIX = 'mushi_rt_'
/** A repeat of a spent refresh token this soon, by the same client, gets the same replacement pair. */
export const REFRESH_GRACE_MS = 10_000

const GRACE_KEY_LABEL = 'mushi-mcp-oauth-refresh-grace-v1'

function b64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function unb64(text: string): Uint8Array {
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** AES-GCM key = HMAC-SHA256(raw spent refresh token, fixed label). */
async function graceKey(spentRefreshToken: string): Promise<CryptoKey> {
  const enc = new TextEncoder()
  const hmac = await crypto.subtle.importKey('raw', enc.encode(spentRefreshToken), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const material = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, enc.encode(GRACE_KEY_LABEL)))
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export interface ReplacementPair {
  accessToken: string
  refreshToken: string
  expiresAt: string
}

/** Seal the replacement pair so only a holder of the spent token can open it. */
export async function sealReplacement(spentRefreshToken: string, pair: ReplacementPair): Promise<string> {
  const iv = new Uint8Array(12)
  crypto.getRandomValues(iv)
  const plain = new TextEncoder().encode(JSON.stringify(pair))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await graceKey(spentRefreshToken), plain))
  return `${b64(iv)}.${b64(sealed)}`
}

/** Open a sealed pair, or null when it does not open with this token. */
export async function openReplacement(spentRefreshToken: string, sealed: string): Promise<ReplacementPair | null> {
  try {
    const [iv, body] = sealed.split('.')
    if (!iv || !body) return null
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await graceKey(spentRefreshToken), unb64(body))
    const pair = JSON.parse(new TextDecoder().decode(plain)) as Partial<ReplacementPair>
    if (typeof pair.accessToken !== 'string' || typeof pair.refreshToken !== 'string' || typeof pair.expiresAt !== 'string') return null
    return { accessToken: pair.accessToken, refreshToken: pair.refreshToken, expiresAt: pair.expiresAt }
  } catch {
    return null
  }
}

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

/** Why a refresh ended a connection: a spent token came back, or its approver lost access. */
export type OAuthRevokeReason = 'refresh_reuse' | 'access_lost'

/** A connection this refresh revoked, for the caller's audit row. */
export interface OAuthRevocation {
  key: OAuthKeyRow
  userId: string
  clientId: string
  reason: OAuthRevokeReason
}

export type RefreshOutcome =
  /** `grace`: a repeat within REFRESH_GRACE_MS got the pair already issued (log it). */
  | { ok: true; accessToken: string; refreshToken: string; expiresIn: number; scopes: string[]; grace?: true }
  | { ok: false; error: 'invalid_grant' | 'server_error'; description: string; revoked?: OAuthRevocation }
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
    /**
     * Records the rotation (ADR 0090) before anything changes. False = the row
     * could not be written: the refresh fails with server_error and the token
     * stays unspent, so the client can retry.
     */
    beforeRotate?: (key: OAuthKeyRow, rotation: { userId: string; clientId: string; nextKeyPrefix: string }) => Promise<boolean>
  },
): Promise<RefreshOutcome> {
  const { refreshToken, clientId, nowMs } = opts
  const dead = (description: string, revoked?: OAuthRevocation): RefreshOutcome =>
    revoked ? { ok: false, error: 'invalid_grant', description, revoked } : { ok: false, error: 'invalid_grant', description }
  if (!refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) return dead('Unknown refresh token. Sign in again.')

  const tokenHash = await sha256hex(refreshToken)
  const { data: token } = await db
    .from('mcp_oauth_refresh_tokens')
    .select(SPENT_COLUMNS)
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
  if (token.used_at) return graceOrReuse(db, token as SpentToken, refreshToken, nowMs)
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
    return dead('You no longer have access to what this connection was granted. Sign in again.', {
      key,
      userId: token.user_id as string,
      clientId: token.client_id as string,
      reason: 'access_lost',
    })
  }

  // The replacement exists before the claim, so a parallel refresh that loses
  // the claim finds it and is handed the same pair (the grace).
  const access = newAccessKey()
  // Audit first (ADR 0090): no rotation without its row. Nothing is spent yet.
  if (opts.beforeRotate) {
    const recorded = await opts.beforeRotate(key, {
      userId: token.user_id as string,
      clientId: token.client_id as string,
      nextKeyPrefix: access.prefix,
    })
    if (!recorded) return { ok: false, error: 'server_error', description: 'Could not record the refresh; retry in a minute.' }
  }
  const accessExpiresAt = accessExpiresAtIso(nowMs)
  const nextRefresh = await issueRefreshToken(db, {
    apiKeyId: key.id,
    clientId: token.client_id as string,
    userId: token.user_id as string,
    resource: (token.resource as string | null) ?? null,
    nowMs,
  })
  if (!nextRefresh) return { ok: false, error: 'server_error', description: 'Could not issue a refresh token; retry.' }
  const nextHash = await sha256hex(nextRefresh)
  const sealed = await sealReplacement(refreshToken, { accessToken: access.raw, refreshToken: nextRefresh, expiresAt: accessExpiresAt })

  // Single use: the UPDATE ... WHERE used_at IS NULL is the lock. Losing the
  // race means another request used this token first: the grace decides.
  const { data: claimed } = await db
    .from('mcp_oauth_refresh_tokens')
    .update({ used_at: new Date(nowMs).toISOString(), replaced_by_hash: nextHash, replacement_sealed: sealed })
    .eq('token_hash', tokenHash)
    .is('used_at', null)
    .select('token_hash')
    .maybeSingle()
  if (!claimed) {
    await db.from('mcp_oauth_refresh_tokens').delete().eq('token_hash', nextHash)
    const { data: spent } = await db
      .from('mcp_oauth_refresh_tokens')
      .select(SPENT_COLUMNS)
      .eq('token_hash', tokenHash)
      .maybeSingle()
    if (!spent?.used_at) return dead('Unknown refresh token. Sign in again.')
    return graceOrReuse(db, spent as SpentToken, refreshToken, nowMs)
  }

  const { data: rotated } = await db
    .from('project_api_keys')
    .update({ key_hash: await sha256hex(access.raw), key_prefix: access.prefix, expires_at: accessExpiresAt })
    .eq('id', key.id)
    .eq('is_active', true)
    .select('id')
    .maybeSingle()
  if (!rotated) {
    // Revoked between the read and the rotation.
    await db.from('mcp_oauth_refresh_tokens').delete().eq('token_hash', nextHash)
    await db.from('mcp_oauth_refresh_tokens').update({ replacement_sealed: null }).eq('token_hash', tokenHash)
    return dead('This connection was revoked. Sign in again.')
  }
  return { ok: true, accessToken: access.raw, refreshToken: nextRefresh, expiresIn: ACCESS_TOKEN_TTL_SECONDS, scopes: key.scopes ?? [] }
}

const SPENT_COLUMNS = 'token_hash, api_key_id, client_id, user_id, resource, expires_at, used_at, replaced_by_hash, replacement_sealed'

interface SpentToken {
  api_key_id: string
  client_id: string
  user_id: string
  used_at: string
  replaced_by_hash?: string | null
  replacement_sealed?: string | null
}

/**
 * A spent refresh token was presented again (the caller already checked the
 * client_id). Within REFRESH_GRACE_MS, while the replacement is unused and in
 * the same connection, hand back that same pair. Anything else is reuse: the
 * connection ends. A connection already ended (removed in the console, which
 * spends its tokens, or ended by an earlier reuse) is only reported as revoked.
 */
async function graceOrReuse(db: Db, spent: SpentToken, presented: string, nowMs: number): Promise<RefreshOutcome> {
  const { data: keyData } = await db.from('project_api_keys').select(KEY_COLUMNS).eq('id', spent.api_key_id).maybeSingle()
  const key = keyData as OAuthKeyRow | null
  if (!key || !key.is_active) return { ok: false, error: 'invalid_grant', description: 'This connection was revoked. Sign in again.' }
  const pair = await gracePair(db, spent, presented, nowMs)
  if (pair) return pair
  await revokeOAuthConnection(db, spent.api_key_id, nowMs)
  return {
    ok: false,
    error: 'invalid_grant',
    description: 'This refresh token was already used, so the connection was ended. Sign in again.',
    revoked: { key, userId: spent.user_id, clientId: spent.client_id, reason: 'refresh_reuse' },
  }
}

async function gracePair(db: Db, spent: SpentToken, presented: string, nowMs: number): Promise<RefreshOutcome | null> {
  const age = nowMs - Date.parse(spent.used_at)
  if (!Number.isFinite(age) || age > REFRESH_GRACE_MS || !spent.replaced_by_hash || !spent.replacement_sealed) return null
  const { data: next } = await db
    .from('mcp_oauth_refresh_tokens')
    .select('api_key_id, client_id, used_at')
    .eq('token_hash', spent.replaced_by_hash)
    .maybeSingle()
  // Same family (connection and client), and the replacement not yet used.
  const sameFamily = next && next.api_key_id === spent.api_key_id && String(next.client_id).toLowerCase() === String(spent.client_id).toLowerCase()
  if (!sameFamily || next.used_at) return null
  const { data: keyData } = await db.from('project_api_keys').select('is_active, scopes').eq('id', spent.api_key_id).maybeSingle()
  const key = keyData as { is_active: boolean; scopes: string[] | null } | null
  if (!key?.is_active) return null
  const pair = await openReplacement(presented, spent.replacement_sealed)
  if (!pair || (await sha256hex(pair.refreshToken)) !== spent.replaced_by_hash) return null
  return {
    ok: true,
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
    expiresIn: expiresInSeconds(pair.expiresAt, nowMs) ?? ACCESS_TOKEN_TTL_SECONDS,
    scopes: key.scopes ?? [],
    grace: true,
  }
}
