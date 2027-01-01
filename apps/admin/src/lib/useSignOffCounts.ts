/**
 * FILE: apps/admin/src/lib/useSignOffCounts.ts
 * PURPOSE: The held-fix counts (GET …/held-fixes?view=counts), for Home's row about live fixes nobody read and for the
 *          same row in the menu's "Needs you" (lib/homeList.ts).
 */

import { useMemo } from 'react'
import { usePageData } from './usePageData'
import { heldCountsPath, type HeldShipCounts } from './homeOwnerGates'
import type { SignOffCountsState } from './signOffs'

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
  return { state, reload: q.reload }
}
