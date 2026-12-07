/**
 * FILE: packages/server/supabase/functions/_shared/account-close-flag.ts
 * PURPOSE: Who may close their own account (api/routes/account-close.ts), release flag
 *          self_close_account. A person has no app ring, so before the flag reaches everyone it
 *          is open only to an operator (MUSHI_OPERATOR_USER_IDS) and to a synthetic test account
 *          an operator minted (synthetic_accounts, ADR 0053), so the close can be tried on
 *          production with a throwaway account first. Stage off is nobody, operators included.
 *          Fails closed: an unread row answers no. Opening it to everyone is a release_flags row
 *          (stage everyone), no deploy.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isOperatorUser } from './operator-gate.ts'
import { releaseFlagStage } from './rollout.ts'

export const ACCOUNT_CLOSE_FLAG = 'self_close_account'

export async function accountCloseOpen(db: SupabaseClient, userId: string): Promise<boolean> {
  try {
    const stage = await releaseFlagStage(db, ACCOUNT_CLOSE_FLAG)
    if (stage === 'everyone') return true
    if (stage !== 'ring0') return false
    if (isOperatorUser(userId)) return true
    const { data, error } = await db.from('synthetic_accounts').select('user_id').eq('user_id', userId).maybeSingle()
    return !error && !!data
  } catch {
    return false
  }
}
