/**
 * FILE: apps/admin/src/lib/promoteSignal.ts
 * PURPOSE: "Promote to bug" for a machine guess (ADR 0075 §7). A guess (a
 *          code-audit finding, a rage click) sits on the Bugs page's Signals
 *          tab with no Fix button. A person promotes it when it is real; the
 *          server (POST /v1/admin/reports/:id/promote) moves it to Bugs and
 *          diagnoses it. The Signals list and the bug page share this.
 */

import { useCallback, useState } from 'react'
import { apiFetch } from './supabase'
import { useToast } from './toast'

interface PromoteResult {
  outcome: 'promoted' | 'already'
  /** 'kept': it already had a diagnosis (a guess filed before signals existed). */
  diagnosis?: 'started' | 'not_started' | 'kept'
  message: string
}

/** Promote one report. `onDone` runs after the server accepted it (reload the list or the page). */
export function usePromoteSignal(onDone: (reportId: string) => void) {
  const toast = useToast()
  const [busyId, setBusyId] = useState<string | null>(null)

  const promote = useCallback(
    async (reportId: string) => {
      setBusyId(reportId)
      const res = await apiFetch<PromoteResult>(`/v1/admin/reports/${encodeURIComponent(reportId)}/promote`, { method: 'POST' })
      setBusyId(null)
      if (!res.ok) {
        toast.error('Could not promote it', res.error?.message ?? 'Nothing was changed. Try again in a moment.')
        return
      }
      // The toast says where it went (live walk 2026-12-01: Promote showed no confirmation).
      toast.success(res.data?.outcome === 'already' ? 'Already in Bugs' : 'Now in Bugs', res.data?.message)
      onDone(reportId)
    },
    [toast, onDone],
  )

  return { promote, busyId }
}
