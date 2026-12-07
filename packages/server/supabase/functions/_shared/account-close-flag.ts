/**
 * FILE: packages/server/supabase/functions/_shared/account-close-flag.ts
 * PURPOSE: Who may close their own account (api/routes/account-close.ts), release flag
 *          self_close_account. A person has no app ring, so before the flag reaches everyone it
 *          is open only to an operator (MUSHI_OPERATOR_USER_IDS) and to a synthetic test account
 *          an operator minted (app_metadata.synthetic, set by the service role at mint, ADR 0053;
 *          a person cannot set app_metadata), so the close can be tried on production with a
 *          throwaway account first. Stage off is nobody, operators included. Fails closed: an
 *          unread flag or user answers no. Opening it to everyone is a release_flags row (stage
 *          everyone), no deploy. No database read beyond the cached release flags: entitlements
 *          runs on every console load (MB-089), and passes the app_metadata it already read.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isOperatorUser } from './operator-gate.ts'
import { releaseFlagStage } from './rollout.ts'

export const ACCOUNT_CLOSE_FLAG = 'self_close_account'

export async function accountCloseOpen(
  db: SupabaseClient,
  userId: string,
  /** The user's app_metadata when the caller already read it; undefined reads it here. */
  appMetadata?: Record<string, unknown> | null,
): Promise<boolean> {
  try {
    const stage = await releaseFlagStage(db, ACCOUNT_CLOSE_FLAG)
    if (stage === 'everyone') return true
    if (stage !== 'ring0') return false
    if (isOperatorUser(userId)) return true
    let meta = appMetadata
    if (meta === undefined) {
      const { data, error } = await db.auth.admin.getUserById(userId)
      if (error) return false
      meta = (data?.user?.app_metadata as Record<string, unknown> | undefined) ?? null
    }
    return meta?.synthetic === true
  } catch {
    return false
  }
}
