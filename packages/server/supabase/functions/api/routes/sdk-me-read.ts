/**
 * FILE: packages/server/supabase/functions/api/routes/sdk-me-read.ts
 * PURPOSE: The one door for /v1/sdk/me/* reads on the public SDK key: the
 *          read budget, and which end user a request may read.
 */
import type { Context } from 'npm:hono@4'
import type { getServiceClient } from '../../_shared/db.ts'
import { projectHasSeenEndUser } from '../../_shared/end-user-footprint.ts'
import { MUSHI_USER_TOKEN_HEADER, verifyEndUserToken } from '../../_shared/end-user-identity.ts'

type Db = ReturnType<typeof getServiceClient>

export type EndUserAccess =
  | { ok: true; endUserId: string | null }
  | { ok: false; status: 401 | 403 | 429 | 500; code: string; message: string }

const SDK_ME_READ_MAX_PER_MINUTE = 300

/** The answer over the project's shared budget for reads on the public SDK key, or null. Fails closed. */
export async function overSdkReadBudget(c: Context, db: Db, projectId: string): Promise<Extract<EndUserAccess, { ok: false }> | null> {
  const { error } = await db.rpc('scoped_rate_limit_claim', {
    p_user_id: projectId,
    p_scope: 'sdk_me_read',
    p_max_per_window: SDK_ME_READ_MAX_PER_MINUTE,
    p_window: '1 minute',
  })
  if (!error) return null
  c.header('Retry-After', '60')
  return { ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many requests. Retry in 60 seconds.' }
}

/**
 * End user for the /v1/sdk/me/{points,tier,history,credits} reads. These run
 * on the public SDK key, which is in every visitor's browser, and end_users
 * are org-wide — so the lookup only resolves users this project has seen, and
 * a presented X-Mushi-User-Token must name the requested user (security pass
 * 2026-09-23). The caller claims the budget first; resolveEndUserForSdkRead
 * does both.
 */
export async function endUserForSdkRead(
  c: Context,
  db: Db,
  projectId: string,
  organizationId: string,
  externalUserId: string,
): Promise<EndUserAccess> {
  const presented = c.req.header(MUSHI_USER_TOKEN_HEADER)
  if (presented) {
    const verified = await verifyEndUserToken(db, projectId, presented)
    if (!verified || verified.externalUserId !== externalUserId) {
      return { ok: false, status: 403, code: 'IDENTITY_SUBJECT_MISMATCH', message: 'X-Mushi-User-Token does not match userId.' }
    }
  }

  const { data: eu } = await db
    .from('end_users')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('external_user_id', externalUserId)
    .maybeSingle()
  if (!eu) return { ok: true, endUserId: null }

  return { ok: true, endUserId: (await projectHasSeenEndUser(db, projectId, eu.id)) ? eu.id : null }
}

export async function resolveEndUserForSdkRead(
  c: Context,
  db: Db,
  projectId: string,
  organizationId: string,
  externalUserId: string,
): Promise<EndUserAccess> {
  return (await overSdkReadBudget(c, db, projectId)) ?? endUserForSdkRead(c, db, projectId, organizationId, externalUserId)
}
