/**
 * FILE: packages/server/supabase/functions/_shared/mfa-policy.ts
 * PURPOSE: A team can require two-step sign-in (organizations.require_mfa,
 *          ADR 0093). jwtAuth asks this module, after it verified the token,
 *          whether the user belongs to any such team; if so a one-step
 *          (aal1) session is refused with MFA_REQUIRED and a sentence that
 *          says what to do. Enrolling and the code prompt talk to Supabase
 *          Auth directly, so a refused session can still finish them.
 *
 *          Answers are kept per worker for CACHE_MS. Turning the setting on
 *          reaches a worker that already answered within that time. A failed
 *          read is never kept and is refused (503), except while migration
 *          20261202240000 is not applied yet (no team can require it then).
 */
import type { Context } from 'npm:hono@4'
import { createTtlCache } from './ttl-cache.ts'
import { log } from './logger.ts'

const CACHE_MS = 60_000
const requiresCache = createTtlCache<boolean>(CACHE_MS, 5_000)

export const MFA_REQUIRED_MESSAGE =
  'Your team requires two-step sign-in. Set up an authenticator app, or enter its code, to continue.'

// deno-lint-ignore no-explicit-any
type Db = any

export type MfaRequirement = { ok: true; required: boolean } | { ok: false; error: string }

function isMissingFunction(error: { code?: string | null } | null): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883'
}

export async function userRequiresMfa(db: Db, userId: string): Promise<MfaRequirement> {
  const hit = requiresCache.get(userId)
  if (hit) return { ok: true, required: hit.value }
  if (typeof db?.rpc !== 'function') return { ok: true, required: false }
  const { data, error } = await db.rpc('user_requires_mfa', { p_user_id: userId })
  if (error) {
    if (isMissingFunction(error)) return { ok: true, required: false }
    return { ok: false, error: error.message ?? 'user_requires_mfa failed' }
  }
  const required = data === true
  requiresCache.set(userId, required)
  return { ok: true, required }
}

/** Forget a cached answer (after the caller changes a team's setting). */
export function forgetMfaRequirement(userId?: string): void {
  if (userId) requiresCache.delete(userId)
  else requiresCache.clear()
}

/**
 * Null when the session may continue; otherwise the response to send.
 * `aal` is the token's `aal` claim ('aal1' | 'aal2').
 */
export async function mfaDenial(c: Context, db: Db, userId: string, aal: string | undefined): Promise<Response | null> {
  if (aal === 'aal2') return null
  const requirement = await userRequiresMfa(db, userId)
  if (!requirement.ok) {
    log.warn('mfa requirement read failed', { userId, error: requirement.error })
    return c.json(
      {
        ok: false,
        error: {
          code: 'MFA_CHECK_UNAVAILABLE',
          message: "Could not check your team's sign-in rules. Try again in a minute.",
        },
      },
      503,
    )
  }
  if (!requirement.required) return null
  return c.json({ ok: false, error: { code: 'MFA_REQUIRED', message: MFA_REQUIRED_MESSAGE } }, 403)
}
