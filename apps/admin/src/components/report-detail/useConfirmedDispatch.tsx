/**
 * FILE: apps/admin/src/components/report-detail/useConfirmedDispatch.tsx
 * PURPOSE: The report page's single way to start a fix. Every control that
 *          dispatches — the triage bar's "Start a fix", the recommendation
 *          card's CTA and its "Retry dispatch" actions — calls `request()`,
 *          which applies the same gate (fixed/dismissed, feature request,
 *          preflight, in flight) and opens the same confirm dialog. The card
 *          used to call dispatch directly: one click started a paid agent run
 *          and a PR with no confirm, even with preflight red (2026-10-04
 *          console audit, group B #19).
 *
 *          The confirm takes optional instructions for the agent (at most
 *          FIX_INSTRUCTIONS_MAX characters). The server keeps them on the job as
 *          a person's note, "What a person asked for" in the agent's prompt
 *          (user-walk 2026-12-06: there was nowhere to say what you wanted).
 *
 *          Who pays (report e25e66ef): with Cursor accounts saved, the dialog
 *          shows the eligible ones by label. The one with the most credit left
 *          is selected, and confirming sends that account id.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { WhoPaysSelect } from '../fixes/WhoPaysSelect'
import { Textarea } from '../ui'
import { useToast } from '../../lib/toast'
import { dispatchBlock, dispatchConfirmBody } from '../../lib/dispatchConfirm'
import { dispatchSetupSteps, type DispatchSetupSteps } from '../../lib/dispatchSetupSteps'
import type { CursorPayersState } from '../../lib/whoPaysChoice'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import type { DispatchTargetRepo } from '../../lib/useDispatchTargetRepo'
import type { ReportDetail } from './types'

/**
 * The gate every dispatch control renders from. `setup` is set only when the
 * dispatch setup is the one thing in the way: the controls then show the
 * steps left as links (DispatchSetupLine), not just a tooltip.
 */
export interface DispatchGate {
  blocked: boolean
  reason: string | null
  setup?: DispatchSetupSteps | null
}

/** The server's limit for a note (person-answer.ts PERSON_NOTE_MAX). */
const FIX_INSTRUCTIONS_MAX = 1000

export interface ConfirmedDispatch {
  /** Open the confirm, or explain why a fix cannot be dispatched. */
  request: () => void
  /** The gate every dispatch control renders from. */
  block: DispatchGate
  /** The confirm dialog; render it once on the page. */
  dialog: ReactNode
}

export function useConfirmedDispatch(input: {
  report: ReportDetail
  preflight?: PreflightState
  repoChoice?: DispatchTargetRepo
  busy: boolean
  /** The report's fix PR that is still open (dispatchBlock blocks a second fix). */
  openPr?: { number: number | null } | null
  /** Saved Cursor accounts for this app. Empty until the project list loads. */
  payers?: CursorPayersState
  /** Starts the fix. `cursorKeyId` is the account the person chose. */
  dispatch: (input?: { instructions?: string; cursorKeyId?: string }) => void | Promise<void>
}): ConfirmedDispatch {
  const { report, preflight, repoChoice, busy, openPr, payers, dispatch } = input
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [instructions, setInstructions] = useState('')
  const [payerId, setPayerId] = useState('auto')
  const { blocked, reason } = dispatchBlock({ report, preflight, busy, openPr })
  // Setup only: the same gate without the preflight would let the fix go.
  const setupOnly = blocked && Boolean(preflight) && !dispatchBlock({ report, preflight: null, busy, openPr }).blocked
  const checks = preflight?.checks
  const setup = useMemo(() => (setupOnly ? dispatchSetupSteps(checks) : null), [setupOnly, checks])
  // Stable identity while the verdict is unchanged, so memoized consumers
  // (the recommendation card) do not recompute every render.
  const block = useMemo<DispatchGate>(() => (setup ? { blocked, reason, setup } : { blocked, reason }), [blocked, reason, setup])

  const request = useCallback(() => {
    if (blocked) {
      if (reason) toast.info('Fix not started', reason)
      return
    }
    setInstructions('')
    setPayerId(payers?.defaultId ?? '')
    setOpen(true)
  }, [blocked, reason, toast, payers?.defaultId])

  useEffect(() => {
    if (!open || !payers?.cursor) return
    setPayerId((cur) => (cur && payers.accounts.some((a) => a.id === cur) ? cur : (payers.defaultId ?? '')))
  }, [open, payers])

  const target = repoChoice?.target
  const dialog = open ? (
    <ConfirmDialog
      title="Start a fix for this report?"
      body={dispatchConfirmBody(
        target
          ? { repoUrl: target.repo_url, baseBranch: target.default_branch }
          : { repoUrl: preflight?.repoUrl, baseBranch: preflight?.baseBranch },
      )}
      confirmLabel="Start a fix"
      confirmDisabled={Boolean(payers?.cursor && (payers.loading || payers.error || !payerId))}
      onCancel={() => setOpen(false)}
      onConfirm={() => {
        setOpen(false)
        const note = instructions.trim()
        const cursorKeyId = payers?.cursor && payerId ? payerId : undefined
        void dispatch({
          ...(note ? { instructions: note } : {}),
          ...(cursorKeyId ? { cursorKeyId } : {}),
        })
      }}
    >
      {payers?.cursor ? (
        payers.loading ? (
          <p className="text-xs text-fg-muted" data-testid="who-pays-loading">Checking which Cursor account pays…</p>
        ) : payers.error ? (
          <p className="text-xs text-danger" role="alert" data-testid="who-pays-error">{payers.error}</p>
        ) : (
          <WhoPaysSelect accounts={payers.accounts} value={payerId} onChange={setPayerId} />
        )
      ) : null}
      <Textarea
        label="Anything the agent should know? (optional)"
        value={instructions}
        maxLength={FIX_INSTRUCTIONS_MAX}
        rows={3}
        onChange={(e) => setInstructions(e.currentTarget.value)}
        placeholder="For example: keep the public API, add a test"
        data-testid="dispatch-instructions"
      />
      <p className="text-xs text-fg-muted">The agent reads it with the report. It cannot change what the agent may touch.</p>
    </ConfirmDialog>
  ) : null

  return { request, block, dialog }
}
