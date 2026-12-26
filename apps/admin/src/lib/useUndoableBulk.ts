/**
 * FILE: apps/admin/src/lib/useUndoableBulk.ts
 * PURPOSE: Wave T.2.4b — wrap a bulk mutation so success produces an "Undo"
 *          toast that, when clicked, posts to /v1/admin/reports/bulk/:id/undo
 *          and restores the prior_state on the backend.
 *
 * DESIGN NOTES:
 *   - This hook is intentionally thin: it doesn't own the bulk call shape,
 *     it just takes the mutation_id out of the `ApiResult` and wires an
 *     action slot onto `toast.success`.
 *   - Undo is fire-and-forget from the component's perspective — success
 *     triggers a second toast ("Undone · N reports restored") and
 *     forces a reload so the UI rehydrates from authoritative state. If
 *     the undo fails (expired / already-undone) we surface the server's
 *     error message so the operator knows to retry manually.
 *   - We don't add any local "optimistic revert" because the operator is
 *     still looking at the post-apply UI when they click Undo; the round
 *     trip + reload is fast enough that flickering optimistic state would
 *     be a net loss.
 */

import { useCallback } from 'react'
import { apiFetch } from './supabase'
import { useToast } from './toast'

export interface BulkApplyResult {
  /** The mutation id returned by /v1/admin/reports/bulk, or null when the
   *  backend couldn't log the mutation (undo will be unavailable). */
  mutationId: string | null
  /** Number of reports the apply actually updated. */
  affected: number
  /** How many were selected. */
  asked: number
  /** Of those, the ones that needed no change ("Already closed"). */
  skipped?: number
  /** What Undo cannot take back (reporters told, issues resolved, fixes stopped); from the server. */
  notUndone?: string[]
}

export interface UndoableBulkOptions {
  /** Toast title for the success case. Example: "Dismissed". */
  successTitle: string
  /** Descriptive suffix — typically "N reports updated". */
  successDescription: string
  /** Called after a successful apply *and* after a successful undo, so the
   *  consumer can refresh its list from authoritative state. */
  onReload: () => void
}

/** Green only when every report asked for changed (2026-12-24: a green "Dismissed" stood above "0 of 2 changed"). */
function appliedAs(verb: string, { affected, asked, skipped = 0 }: BulkApplyResult): { say: 'success' | 'info' | 'warn'; title: string } {
  if (affected === 0) return { say: 'info', title: 'Nothing changed' }
  if (affected >= asked) return { say: 'success', title: verb }
  return { say: affected + skipped >= asked ? 'info' : 'warn', title: `${verb}: ${affected} of ${asked}` }
}

export function useUndoableBulk() {
  const toast = useToast()

  const announce = useCallback(
    (result: BulkApplyResult, opts: UndoableBulkOptions) => {
      const { say, title } = appliedAs(opts.successTitle, result)
      if (result.mutationId) {
        // Undo is honest about its limits: the toast says what it will not take back.
        const keeps = result.notUndone?.length ? ` Undo restores the fields only: ${result.notUndone.join(' ')}` : ''
        toast[say](title, `${opts.successDescription}${keeps}`, {
          label: 'Undo',
          onClick: async () => {
            const res = await apiFetch<{ mutation_id: string; restored: number; notUndone?: string[] }>(
              `/v1/admin/reports/bulk/${result.mutationId}/undo`,
              { method: 'POST' },
            )
            if (!res.ok) {
              toast.error('Undo failed', res.error?.message ?? 'Unknown error')
              return
            }
            const restored = res.data?.restored ?? 0
            const left = res.data?.notUndone ?? []
            // A report that was changed again since keeps its newer value, so an undo can put back a part, or none.
            const part = restored > 0 && restored < result.affected
            toast[part ? 'warn' : 'info'](
              restored === 0 ? 'Nothing was undone' : part ? `Undone: ${restored} of ${result.affected}` : 'Undone',
              `${restored} ${restored === 1 ? 'report' : 'reports'} restored.${left.length ? ` Not undone: ${left.join(' ')}` : ''}`,
            )
            opts.onReload()
          },
        })
        return
      }
      // No mutation_id → the backend didn't log the bulk apply (table
      // missing / insert failed). We still confirm the apply succeeded but
      // omit the Undo action rather than showing a broken affordance.
      toast[say](title, opts.successDescription)
    },
    [toast],
  )

  return { announce }
}
