/**
 * FILE: apps/admin/src/components/prompt-lab/RolloutApprovalDialog.tsx
 * PURPOSE: The one way to give a prompt version reports or make it the one in
 *          use (ADR 0089). It shows the version's golden-set check, lets an
 *          owner or admin run it, and approves only when the check passed;
 *          without a passing check an owner can still approve with a written
 *          reason, which is kept in the audit log.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { Modal } from '../Modal'
import type { PromptVersion } from './types'
import { STAGE_LABELS } from './types'
import { MIN_REASON_CHARS, rolloutApprovalState, type PromptEvalRun } from './rolloutApproval'

export interface RolloutApproval {
  trafficPct: number | null
  evalRunId: string | null
  overrideReason: string | null
}

interface Props {
  prompt: PromptVersion
  action: 'traffic' | 'activate'
  /** Share to approve for a traffic change (the dialog lets the person change it). */
  initialPct?: number
  run: PromptEvalRun | null | undefined
  checking: boolean
  approving: boolean
  onRunCheck: () => void
  onApprove: (approval: RolloutApproval) => void
  onCancel: () => void
}

export function RolloutApprovalDialog({
  prompt,
  action,
  initialPct = 10,
  run,
  checking,
  approving,
  onRunCheck,
  onApprove,
  onCancel,
}: Props) {
  const [pct, setPct] = useState(String(initialPct))
  const [reason, setReason] = useState('')
  const state = rolloutApprovalState(prompt, run)
  const stageName = STAGE_LABELS[prompt.stage] ?? prompt.stage
  const pctNum = Number(pct)
  const pctValid = action === 'activate' || (Number.isFinite(pctNum) && pctNum >= 1 && pctNum <= 100)
  const reasonValid = !state.needsReason || reason.trim().length >= MIN_REASON_CHARS
  const busy = checking || approving

  const title = action === 'activate'
    ? `Make ${prompt.version} the ${stageName} prompt in use?`
    : `Test ${prompt.version} on a share of reports?`
  const body = action === 'activate'
    ? `Every new ${stageName} report uses this version, and the tests in this step stop. You can switch back later.`
    : 'The share of new reports this version handles. The version in use keeps the rest. Only one test runs per step.'

  return (
    <Modal open onClose={onCancel} title={title} size="sm" dismissible={!busy}>
      <div className="space-y-2" data-testid="prompt-rollout-approval">
        <p className="text-2xs text-fg-secondary leading-snug">{body}</p>

        <div className="rounded-sm border border-edge-subtle bg-surface-overlay px-2 py-1.5 space-y-1">
          <p className="text-2xs font-medium text-fg">Golden-set check</p>
          <p className="text-2xs text-fg-secondary leading-snug" data-testid="prompt-rollout-check-line">{state.line}</p>
          <Btn kind="run" type="button" variant="ghost" onClick={onRunCheck} loading={checking} disabled={approving}>
            {state.status === 'none' ? 'Run the check' : 'Run it again'}
          </Btn>
        </div>

        {action === 'traffic' && (
          <label className="block text-2xs font-medium text-fg-muted">
            Share of reports, % (1–100)
            <input
              type="number"
              min={1}
              max={100}
              value={pct}
              onChange={(e) => setPct(e.currentTarget.value)}
              disabled={busy}
              className="mt-1 w-full bg-surface-overlay border border-edge-subtle rounded-sm px-2 py-1.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 disabled:opacity-60"
            />
          </label>
        )}

        {state.needsReason && (
          <label className="block text-2xs font-medium text-fg-muted">
            Owner only: why approve without a passing check?
            <textarea
              value={reason}
              onChange={(e) => setReason(e.currentTarget.value)}
              disabled={busy}
              rows={2}
              placeholder="For example: the check set has no cases for this kind of report yet."
              className="mt-1 w-full bg-surface-overlay border border-edge-subtle rounded-sm px-2 py-1.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 disabled:opacity-60"
            />
            <span className="block text-fg-muted font-normal mt-0.5">The reason and your name go in the audit log.</span>
          </label>
        )}

        <div className="flex justify-end gap-1.5 pt-1">
          <Btn kind="quiet" type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Btn>
          <Btn kind="save"
            type="button"
            data-primary
            loading={approving}
            disabled={checking || !pctValid || !reasonValid}
            onClick={() =>
              onApprove({
                trafficPct: action === 'traffic' ? Math.round(pctNum) : null,
                evalRunId: state.evalRunId,
                overrideReason: state.needsReason ? reason.trim() : null,
              })
            }
          >
            {action === 'activate' ? 'Approve and switch' : 'Approve test'}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}
