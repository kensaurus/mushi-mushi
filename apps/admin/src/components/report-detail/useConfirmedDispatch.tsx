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
 *          AGENT_WORDS_MAX characters). The server keeps them on the job as
 *          a person's note, "What a person asked for" in the agent's prompt
 *          (user-walk 2026-12-06: there was nowhere to say what you wanted).
 *
 *          Who pays (#1417): an app whose fixes run on Cursor shows its accounts
 *          (useWhoPays). The fix cannot start before the payer is known.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { WhoPaysField } from '../fixes/WhoPaysField'
import { WordsCount } from '../fixes/WordsCount'
import { Textarea } from '../ui'
import { usePhone } from '../../lib/phone'
import { NOT_SENT, noNetwork } from '../../lib/connection'
import { useToast } from '../../lib/toast'
import { dispatchBlock, dispatchConfirmBody } from '../../lib/dispatchConfirm'
import { useWhoPays } from '../../lib/useWhoPays'
import { AGENT_WORDS_MAX } from '../../lib/fixTogether'
import { dispatchSetupSteps, type DispatchSetupSteps } from '../../lib/dispatchSetupSteps'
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
  /** Starts the fix; `instructions` is the person's note, or undefined. Resolves to false when it was refused (and says why). */
  dispatch: (input: { instructions?: string; cursorKeyId?: string }) => unknown
}): ConfirmedDispatch {
  const { report, preflight, repoChoice, busy, openPr, dispatch } = input
  const toast = useToast()
  const phone = usePhone()
  const [open, setOpen] = useState(false)
  const [instructions, setInstructions] = useState('')
  const [starting, setStarting] = useState(false)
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
    // The sheet asks the server who pays, so without a network its button would stay grey.
    if (noNetwork()) {
      toast.error('Fix not started', NOT_SENT)
      return
    }
    setInstructions('')
    setOpen(true)
  }, [blocked, reason, toast])

  const who = useWhoPays({ open, projectId: report.project_id, agent: 'project', targetRepoId: repoChoice?.dispatchTargetRepoId })
  const target = repoChoice?.target
  const dialog = open ? (
    <ConfirmDialog confirmKind="fix"
      title="Start a fix for this report?"
      body={dispatchConfirmBody({
        ...(target ? { repoUrl: target.repo_url, baseBranch: target.default_branch } : { repoUrl: preflight?.repoUrl, baseBranch: preflight?.baseBranch }),
        cursor: who.state === 'choose' ? { model: who.model, modelBy: who.modelBy } : null,
      })}
      confirmLabel="Start a fix"
      confirmDisabled={!who.ready || instructions.trim().length > AGENT_WORDS_MAX}
      onCancel={() => setOpen(false)}
      loading={starting}
      onConfirm={async () => {
        const note = instructions.trim()
        setStarting(true)
        const started = await dispatch({ ...(note ? { instructions: note } : {}), ...(who.cursorKeyId ? { cursorKeyId: who.cursorKeyId } : {}) })
        setStarting(false)
        // Refused: the dialog stays with what was typed.
        if (started !== false) setOpen(false)
      }}
    >
      <Textarea
        label="Anything the agent should know? (optional)"
        value={instructions}
        rows={3}
        onChange={(e) => setInstructions(e.currentTarget.value)}
        placeholder="For example: keep the public API, add a test"
        data-testid="dispatch-instructions"
        // On a phone the keyboard would cover the button, and the field is optional.
        data-autofocus={phone ? undefined : ''}
      />
      <WordsCount text={instructions}>The agent reads it with the report. It cannot change what the agent may touch.</WordsCount>
      <WhoPaysField who={who} />
    </ConfirmDialog>
  ) : null

  return { request, block, dialog }
}
