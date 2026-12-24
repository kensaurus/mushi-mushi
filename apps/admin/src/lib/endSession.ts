/**
 * FILE: apps/admin/src/lib/endSession.ts
 * PURPOSE: End the session on this device whatever the sign-in server does. The
 *          library's own sign-out keeps the session when the server answers with
 *          an error or cannot be reached.
 */
import type { Session } from '@supabase/supabase-js'
import { removeAccount } from './accountSessions'
import { debugWarn } from './debug'
import { supabase } from './supabase'

/** Sent when the browser kept the session; SignOutFailedHost tells the person. */
export const SIGN_OUT_FAILED_EVENT = 'mushi:sign-out-failed'

/** How long each of the two server calls may hold up a sign-out. */
const SERVER_WAIT_MS = 4_000

/** The answer, or null when it fails or takes too long. */
async function orNull<T>(answer: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SERVER_WAIT_MS)
  })
  try {
    return await Promise.race([answer.catch(() => null), tooLong])
  } finally {
    clearTimeout(timer)
  }
}

function storedSession(key: string): Partial<Session> | null {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null') as Partial<Session> | null
  } catch {
    return null
  }
}

/**
 * Resolves once this browser holds no session any more, and rejects when it
 * could not be removed. Every other device is signed out too when the server
 * can be reached, as before.
 */
export async function endSessionOnThisDevice(): Promise<void> {
  const key = supabase.auth['storageKey']
  const userId = storedSession(key)?.user?.id
  // An expired access token is renewed here: the server only accepts a valid one.
  const token = (await orNull(supabase.auth.getSession()))?.data.session?.access_token

  // Checked before the library hears of it: its "signed out" event empties the page in every tab.
  window.localStorage.removeItem(key)
  if (window.localStorage.getItem(key) !== null) throw new Error('The session is still stored on this device.')
  // Without a stored session the library asks no server: it clears the rest and tells every tab.
  await orNull(supabase.auth.signOut({ scope: 'local' }))
  if (userId) removeAccount(userId)

  if (!token) return
  const answer = await orNull(supabase.auth.admin.signOut(token, 'global'))
  if (!answer || answer.error) debugWarn('auth', 'Signed out on this device only: the sign-in server did not confirm it.')
}
