/**
 * FILE: packages/server/supabase/functions/_shared/mfa-policy.ts
 * PURPOSE: Who needs a two-step (aal2) session (ADR 0093): a person with a
 *          verified second factor, and every member of a team that requires
 *          one (organizations.require_mfa). jwtAuth asks this module, after
 *          it verified the token; if the answer is yes, a one-step (aal1)
 *          session is refused with MFA_REQUIRED and a sentence that says
 *          what to do. Enrolling and the code prompt talk to Supabase
 *          Auth directly, so a refused session can still finish them.
 *
 *          Answers are kept per worker for CACHE_MS, so a change of the team's
 *          setting or of a person's factors reaches every worker within that
 *          time. A read that fails, for any reason, is never kept and is
 *          refused (503): not knowing is not "not needed".
 */
import type { Context } from 'npm:hono@4'
import { createTtlCache } from './ttl-cache.ts'
import { log } from './logger.ts'

const CACHE_MS = 60_000
const requiresCache = createTtlCache<boolean>(CACHE_MS, 5_000)

export const MFA_REQUIRED_MESSAGE =
  'This account needs two-step sign-in. Enter the code from your authenticator app, or set one up, to continue.'

// deno-lint-ignore no-explicit-any
type Db = any

export type MfaRequirement = { ok: true; required: boolean } | { ok: false; error: string }

export async function userRequiresMfa(db: Db, userId: string): Promise<MfaRequirement> {
  const hit = requiresCache.get(userId)
  if (hit) return { ok: true, required: hit.value }
  const { data, error } = await db.rpc('user_requires_mfa', { p_user_id: userId })
  if (error) return { ok: false, error: error.message ?? 'user_requires_mfa failed' }
  if (typeof data !== 'boolean') return { ok: false, error: 'user_requires_mfa gave no answer' }
  const required = data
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
          message: 'Could not check the sign-in rules for this account. Try again in a minute.',
        },
      },
      503,
    )
  }
  if (!requirement.required) return null
  return c.json({ ok: false, error: { code: 'MFA_REQUIRED', message: MFA_REQUIRED_MESSAGE } }, 403)
}
