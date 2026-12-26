/**
 * FILE: apps/admin/src/components/screens/useHashPictures.ts
 * PURPOSE: Has the server read the pictures of an older phone check, once per check, so look-alikes are found.
 */

import { useEffect, useRef } from 'react'
import { apiFetchMutate } from '../../lib/supabase'

/**
 * An older phone check has screenshots and no picture hash. The page read never hashes; this calls the
 * small hashing route until none is left, then reads once (Mushi's review of #1415: one batch left the
 * rest unchecked). One retry for a failed call; a viewer is refused, so asks for nothing.
 */
export function useHashPictures({ projectId, runId, left, canEditProject, reload }: { projectId: string; runId: string | undefined; left: number; canEditProject: boolean; reload: () => void }) {
  const hashedRuns = useRef(new Set<string>())
  useEffect(() => {
    if (!canEditProject || !runId || left <= 0 || hashedRuns.current.has(runId)) return
    hashedRuns.current.add(runId)
    let cancelled = false
    void (async () => {
      const path = `/v1/admin/projects/${projectId}/ux-scorecard/${encodeURIComponent(runId)}/pictures`
      let hashed = 0
      let retried = false
      // At most 200 screens a check, a batch of 1 or more each call: 200 calls is the ceiling.
      for (let i = 0; i < 200 && !cancelled; i++) {
        const r = await apiFetchMutate<{ hashed: number; remaining: number }>(path, { method: 'POST', body: '{}' })
        if (!r.ok) {
          if (retried || r.error?.code === 'FORBIDDEN') break
          retried = true
          continue
        }
        hashed += r.data?.hashed ?? 0
        if ((r.data?.remaining ?? 0) <= 0) break
      }
      if (!cancelled && hashed > 0) reload()
    })()
    return () => {
      cancelled = true
    }
  }, [canEditProject, projectId, runId, left, reload])
}
