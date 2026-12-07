/**
 * FILE: packages/server/supabase/functions/_shared/account-ban.ts
 * PURPOSE: Whether a sign-in is banned, read fresh from the auth server. An access token stays valid
 *          for up to an hour after a ban (auth.ts verifies it locally), so anything that pays out
 *          asks here first: the gift-card redeem route and the Tremendous worker.
 *          'unknown' when it cannot be read: callers refuse to pay rather than guess.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export type AccountState = { state: 'ok'; email: string | null } | { state: 'banned' } | { state: 'unknown' }

export async function accountState(db: SupabaseClient, authUserId: string, now = Date.now()): Promise<AccountState> {
  try {
    const { data, error } = await db.auth.admin.getUserById(authUserId)
    if (error || !data?.user) return { state: 'unknown' }
    const until = (data.user as { banned_until?: string | null }).banned_until
    if (until && Date.parse(until) > now) return { state: 'banned' }
    return { state: 'ok', email: data.user.email ?? null }
  } catch {
    return { state: 'unknown' }
  }
}
