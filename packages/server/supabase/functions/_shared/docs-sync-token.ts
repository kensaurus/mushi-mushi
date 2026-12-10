/**
 * FILE: packages/server/supabase/functions/_shared/docs-sync-token.ts
 * PURPOSE: A short-lived, single-purpose credential for the docs site's
 *          migration-checklist sync (ADR 0091).
 *
 * The docs site lives on kensaur.us, an origin shared with other apps. It
 * used to receive the console's full Supabase access token through the
 * /docs-bridge popup and keep it in sessionStorage there, which handed a
 * token for the whole console API to the shared origin. Now the console mints
 * this token instead:
 *   - it is accepted ONLY by /v1/admin/migrations/progress* (no other route
 *     knows the `mdt_` format; jwtAuth rejects it as an invalid JWT);
 *   - it names one user and expires after DOCS_SYNC_TOKEN_TTL_SECONDS;
 *   - it is an HMAC-SHA256 over the payload with a server secret
 *     (MUSHI_DOCS_SYNC_SECRET, else derived from the service-role key), so
 *     it cannot be forged or widened by the browser holding it.
 *
 * Format: `mdt_<base64url(json payload)>.<base64url(hmac)>`.
 */

import type { Context, Next } from 'npm:hono@4'
import { runForRequestMethod } from './request-write-scope.ts'

export const DOCS_SYNC_TOKEN_PREFIX = 'mdt_'
export const DOCS_SYNC_TOKEN_TTL_SECONDS = 60 * 60
export const DOCS_SYNC_AUDIENCE = 'mushi-docs-migrations'
const SIGNING_LABEL = 'mushi-docs-sync-token-v1:'

interface DocsSyncPayload {
  sub: string
  aud: string
  iat: number
  exp: number
}

const enc = new TextEncoder()

function b64urlEncode(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlDecode(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ])
}

export function isDocsSyncToken(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.startsWith(DOCS_SYNC_TOKEN_PREFIX)
}

export async function mintDocsSyncToken(
  secret: string,
  userId: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  if (!secret) throw new Error('docs sync secret is not configured')
  if (!userId) throw new Error('userId is required')
  const payload: DocsSyncPayload = {
    sub: userId,
    aud: DOCS_SYNC_AUDIENCE,
    iat: nowSeconds,
    exp: nowSeconds + DOCS_SYNC_TOKEN_TTL_SECONDS,
  }
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)))
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(SIGNING_LABEL + body)))
  return { token: `${DOCS_SYNC_TOKEN_PREFIX}${body}.${b64urlEncode(sig)}`, expiresAt: payload.exp }
}

/** The user id the token names, or null when it is malformed, forged, for another audience or expired. */
export async function verifyDocsSyncToken(
  secret: string,
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!secret || !isDocsSyncToken(token)) return null
  const rest = token.slice(DOCS_SYNC_TOKEN_PREFIX.length)
  const dot = rest.indexOf('.')
  if (dot <= 0 || dot !== rest.lastIndexOf('.')) return null
  const body = rest.slice(0, dot)
  const sig = b64urlDecode(rest.slice(dot + 1))
  if (!sig || sig.length !== 32) return null
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig, enc.encode(SIGNING_LABEL + body))
  if (!ok) return null
  const raw = b64urlDecode(body)
  if (!raw) return null
  let payload: Partial<DocsSyncPayload>
  try {
    payload = JSON.parse(new TextDecoder().decode(raw)) as Partial<DocsSyncPayload>
  } catch {
    return null
  }
  if (payload.aud !== DOCS_SYNC_AUDIENCE) return null
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) return null
  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds) return null
  if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + 60) return null
  return payload.sub
}

/** MUSHI_DOCS_SYNC_SECRET, else a value derived from the service-role key. Empty when neither is set. */
export function docsSyncSecretFrom(env: { explicit?: string | null; serviceRoleKey?: string | null }): string {
  const explicit = (env.explicit ?? '').trim()
  if (explicit) return explicit
  const srk = (env.serviceRoleKey ?? '').trim()
  return srk ? `${SIGNING_LABEL}${srk}` : ''
}

export function docsSyncSecret(): string {
  return docsSyncSecretFrom({
    explicit: Deno.env.get('MUSHI_DOCS_SYNC_SECRET'),
    serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  })
}

/**
 * Route middleware for the migration-progress routes: a valid docs sync
 * token authenticates its user; any other Bearer value goes to `fallback`
 * (jwtAuth), so the console keeps using its normal session.
 */
export function docsSyncTokenOrJwt(
  fallback: (c: Context, next: Next) => Promise<Response | void>,
  secret: () => string = docsSyncSecret,
): (c: Context, next: Next) => Promise<Response | void> {
  return async (c, next) => {
    const header = c.req.header('Authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
    if (!isDocsSyncToken(token)) return await fallback(c, next)
    const userId = await verifyDocsSyncToken(secret(), token)
    if (!userId) {
      return c.json(
        {
          ok: false,
          error: { code: 'INVALID_DOCS_TOKEN', message: 'Docs sign-in expired. Sign in from the docs page again.' },
        },
        401,
      )
    }
    c.set('userId', userId)
    c.set('authMethod', 'docsToken')
    // As every sign-in: a changing request runs in the write scope (viewers read only, review r5).
    await runForRequestMethod(c.req.method, () => next())
  }
}
