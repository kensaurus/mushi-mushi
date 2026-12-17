/**
 * FILE: packages/server/supabase/functions/_shared/rate-limit-actor.ts
 * PURPOSE: A stable pseudo-UUID for a rate limit keyed by something that is not a user (an IP, a
 *          reporter token), so it can use `scoped_rate_limit_claim`, whose `user_id` was generalized
 *          to an opaque actor id (20260702035407_scoped_rate_limits_generalize_actor.sql). SHA-256 of
 *          `scope:key`, first 16 bytes as 8-4-4-4-12 hex: Postgres's `uuid` type checks only that
 *          shape. Import-free, so route tests that mock cli-auth.ts still get the real one.
 */
export async function ipRateLimitActorId(ip: string, scope: string): Promise<string> {
  // Scope is folded into the hash input (not just the RPC's own `p_scope`
  // column) so the same IP produces unrelated buckets per endpoint —
  // defense in depth in case a future call site reuses a scope string.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${scope}:${ip}`))
  const hex = Array.from(new Uint8Array(hash).slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}
