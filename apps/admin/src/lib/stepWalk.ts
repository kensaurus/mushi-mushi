/**
 * FILE: apps/admin/src/lib/stepWalk.ts
 * PURPOSE: When a bug moved to its next step since you last looked at the menu, the dot on the menu's line walks
 *          that one step, once (ADR 0176). The last look is kept per app for this tab's session. The first look,
 *          a page opened again and a change of app move nothing.
 */

import { useCallback, useEffect, useState } from 'react'
import { wayWalked, type BugCounts } from './bugCounts'
import type { JourneyStepId } from './navRegistry'

const KEY = 'mushi:bugs-last-seen:'

function lastSeen(projectId: string): BugCounts | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY + projectId) ?? 'null') as BugCounts | null
  } catch {
    return null
  }
}

/** A number that could not be read now keeps what was last seen. */
function remember(projectId: string, before: BugCounts | null, now: BugCounts): void {
  const seen = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v ?? before?.[k as keyof BugCounts] ?? null]))
  try {
    window.sessionStorage.setItem(KEY + projectId, JSON.stringify(seen))
  } catch {
    /* private mode: nothing is remembered, so nothing walks */
  }
}

/** The step the dot walks into now, and what ends the walk. Call it where the menu is drawn, and only there. */
export function useStepWalk(projectId: string | null, counts: BugCounts | null): [JourneyStepId | null, () => void] {
  const [walk, setWalk] = useState<{ projectId: string; step: JourneyStepId } | null>(null)
  useEffect(() => {
    if (!projectId || !counts) return
    const before = lastSeen(projectId)
    const step = wayWalked(before, counts)
    remember(projectId, before, counts)
    if (step) setWalk({ projectId, step })
  }, [projectId, counts])
  const done = useCallback(() => setWalk(null), [])
  return [walk && walk.projectId === projectId ? walk.step : null, done]
}
