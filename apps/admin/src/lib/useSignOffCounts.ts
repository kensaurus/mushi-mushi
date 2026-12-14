/**
 * FILE: apps/admin/src/lib/useSignOffCounts.tsx
 * PURPOSE: The held-fix counts (GET …/held-fixes?view=counts) for Home's Sign-offs line, and the
 *          last counts Home or Sign-offs read, for the sidebar's Sign-offs badge.
 *
 *          The sidebar asks for nothing itself: a read on every page put four pages over the
 *          console's 12-call first-load budget (check:page-layout C5). Home and Sign-offs already
 *          read the counts; each publishes what it read, and the badge shows the newest of those.
 *          Until one of them was opened in this tab, the badge shows nothing (never a 0).
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { usePageData } from './usePageData'
import { heldCountsPath, type HeldShipCounts } from './homeOwnerGates'
import type { HeldCounts } from './heldCounts'
import type { SignOffCountsState } from './signOffs'

const known = new Map<string, HeldCounts>()
const listeners = new Set<() => void>()

/** Home's and Sign-offs' newest counts for an app, for the sidebar badge. */
export function publishSignOffCounts(projectId: string, counts: HeldCounts): void {
  if (known.get(projectId) === counts) return
  known.set(projectId, counts)
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * The newest counts Home or Sign-offs read for this app in this tab; null before either did, or
 * for someone who cannot decide held fixes (a viewer, or a role still loading).
 */
export function useKnownSignOffCounts(projectId: string | null, canAct: boolean): HeldCounts | null {
  const counts = useSyncExternalStore(subscribe, () => (projectId ? (known.get(projectId) ?? null) : null))
  return canAct ? counts : null
}

/**
 * Home's read of the counts, for someone who can act on held fixes (owner, admin or member); not
 * asked for anyone else. An answer without counts (an older server) is a failed read, never
 * "nothing waiting".
 */
export function useSignOffCounts(projectId: string | null, canAct: boolean): { state: SignOffCountsState; reload: () => void } {
  const path = heldCountsPath(projectId, canAct)
  const q = usePageData<HeldShipCounts>(path)
  const state = useMemo((): SignOffCountsState => {
    if (!path) return { kind: 'not_asked' }
    if (q.error || (q.data && !q.data.counts)) return { kind: 'failed' }
    if (!q.data?.counts) return { kind: 'pending' }
    return { kind: 'ready', counts: q.data.counts }
  }, [path, q.error, q.data])
  useEffect(() => {
    if (projectId && state.kind === 'ready') publishSignOffCounts(projectId, state.counts)
  }, [projectId, state])
  return { state, reload: q.reload }
}
