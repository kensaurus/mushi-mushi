/**
 * FILE: apps/admin/src/lib/useIconNumber.ts
 * PURPOSE: Keeps the number on the installed app's icon at what needs this person in all their apps:
 *          the counts that Home and the app switcher show. It is read when the app opens or comes to
 *          the front, a moment after a change made here, and when the app is left. While the app is
 *          closed only a notice brings a new number (sw.ts), so a bug decided on a computer still
 *          counts on the phone until then.
 */
import { useEffect } from 'react'
import { useAuth } from './auth'
import { noNetwork, onAskAgain } from './connection'
import { onWrote, setIconNumber, showsIconNumber } from './iconNumber'
import { NEEDS_YOU_COUNTS_PATH, needsYouEverywhere, type NeedsYouCounts } from './otherAppsNeedYou'
import { isStandalone } from './standalone'
import { apiFetch } from './supabase'

/** A decision is several requests; they are counted once, together. */
const AFTER_A_CHANGE_MS = 3_000
/** Going back and forth between apps does not ask every time. */
const FRESH_MS = 60_000

export function useIconNumber(): void {
  const { user } = useAuth()
  const userId = user?.id ?? null

  useEffect(() => {
    if (!userId || !isStandalone() || !showsIconNumber()) return
    let gone = false
    let changed = false
    let readAt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      clearTimeout(timer)
      if (noNetwork()) return
      changed = false
      readAt = Date.now()
      const res = await apiFetch<NeedsYouCounts>(NEEDS_YOU_COUNTS_PATH, { scope: 'enumeration', cache: 'no-store' })
      if (!gone && res.ok && res.data) setIconNumber(needsYouEverywhere(res.data))
    }
    const looked = () => {
      if (changed || Date.now() - readAt > FRESH_MS) void read()
    }
    const stops = [
      onWrote(() => {
        changed = true
        clearTimeout(timer)
        timer = setTimeout(() => void read(), AFTER_A_CHANGE_MS)
      }),
      onAskAgain(looked),
    ]
    document.addEventListener('visibilitychange', looked)
    void read()
    return () => {
      gone = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', looked)
      for (const stop of stops) stop()
    }
  }, [userId])
}
