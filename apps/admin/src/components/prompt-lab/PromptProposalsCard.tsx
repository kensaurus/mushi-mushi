/**
 * FILE: apps/admin/src/components/prompt-lab/PromptProposalsCard.tsx
 * PURPOSE: Versions the grading run suggests switching to (ADR 0089). Mushi
 *          never switches on its own: an owner or admin reviews the
 *          suggestion, runs the golden-set check, and approves or dismisses.
 */

import { Btn, Card } from '../ui'
import type { PromptVersion } from './types'
import { STAGE_LABELS } from './types'
import type { PromptProposal } from './rolloutApproval'

interface Props {
  proposals: PromptProposal[]
  prompts: PromptVersion[]
  onReview: (proposal: PromptProposal) => void
  onDismiss: (proposal: PromptProposal) => void
}

export function PromptProposalsCard({ proposals, prompts, onReview, onDismiss }: Props) {
  if (proposals.length === 0) return null
  const name = (id: string | null) => prompts.find((p) => p.id === id)?.version ?? 'a version no longer listed'
  return (
    <section data-testid="prompt-proposals-card">
      <Card elevated className="p-3">
        <h3 className="text-xs font-semibold text-fg-secondary mb-1">Ready to switch: needs your approval</h3>
        <p className="text-2xs text-fg-muted mb-2 leading-snug">
          These versions grade higher than the one in use. Mushi Mushi does not switch on its own.
        </p>
        <ul className="divide-y divide-edge-subtle">
          {proposals.map((p) => (
            <li key={p.id} className="py-1.5 flex flex-wrap items-center gap-2" data-testid="prompt-proposal-row">
              <span className="min-w-0 flex-1 text-2xs text-fg leading-snug">
                {STAGE_LABELS[p.stage] ?? p.stage}: <span className="font-mono">{name(p.candidate_version_id)}</span> grades{' '}
                {p.candidate_score.toFixed(2)} over {p.candidate_evals} reports
                {p.active_score != null ? `, against ${p.active_score.toFixed(2)} for ${name(p.active_version_id)}` : ''}.
              </span>
              <Btn kind="save" glyph="cross" variant="ghost" onClick={() => onDismiss(p)}>Dismiss</Btn>
              <Btn kind="open" data-primary onClick={() => onReview(p)}>Review and approve</Btn>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  )
}
