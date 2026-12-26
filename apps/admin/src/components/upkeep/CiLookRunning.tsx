/**
 * FILE: apps/admin/src/components/upkeep/CiLookRunning.tsx
 * PURPOSE: How long a look at the CI has been running, second by second. A screen reader hears that it runs, not the
 *          seconds. And whether a moment is still to come, for a button that has to wait for it.
 */

import { useEffect, useState } from 'react'
import { formatDuration } from '../../lib/voiceRecorder'

export function CiLookTime({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  return <span aria-hidden="true" className="tabular-nums">{formatDuration(now - Date.parse(startedAt))}</span>
}

/** True until `at` has passed. */
export function useStillToCome(at: string | null | undefined): boolean {
  const [, tick] = useState(0)
  const left = at ? Date.parse(at) - Date.now() : 0
  useEffect(() => {
    if (!(left > 0)) return
    const t = window.setTimeout(() => tick((n) => n + 1), left + 250)
    return () => window.clearTimeout(t)
    // Only another moment needs another timer.
  }, [at])
  return left > 0
}
