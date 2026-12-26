/**
 * FILE: apps/admin/src/components/prompt-lab/PromptProposalsCard.tsx
 * PURPOSE: Versions the grading run suggests switching to (ADR 0089). Mushi
 *          never switches on its own: an owner or admin reviews the
 *          suggestion, runs the golden-set check, and approves or dismisses.
 */

import { Btn, Section } from '../ui'
import type { PromptVersion } from './types'
import { STAGE_LABELS } from './types'
import type { PromptProposal } from './rolloutApproval'

interface Props {
  proposals: PromptProposal[]
  prompts: PromptVersion[]
  onReview: (proposal: PromptProposal) => void
  onDismiss: (proposal: PromptProposal) => void
}

const pct = (score: number) => `${Math.round(score * 100)}%`

export function PromptProposalsCard({ proposals, prompts, onReview, onDismiss }: Props) {
  if (proposals.length === 0) return null
  const name = (id: string | null) => prompts.find((p) => p.id === id)?.version ?? 'a version no longer listed'
  return (
    <section data-testid="prompt-proposals-card">
      <Section title="Ready to switch: needs your approval">
        <p className="mb-1 text-sm text-fg-secondary">
          These versions grade higher than the one in use. Mushi Mushi does not switch on its own.
        </p>
        <ul className="divide-y divide-edge-subtle">
          {proposals.map((p) => (
            <li key={p.id} className="py-1.5 flex flex-wrap items-center gap-2" data-testid="prompt-proposal-row">
              <span className="min-w-0 flex-1 basis-64 text-sm text-fg">
                {STAGE_LABELS[p.stage] ?? p.stage}: <span>{name(p.candidate_version_id)}</span> grades{' '}
                {pct(p.candidate_score)} over {p.candidate_evals} reports
                {p.active_score != null ? `, against ${pct(p.active_score)} for ${name(p.active_version_id)}` : ''}.
              </span>
              <Btn kind="save" glyph="cross" variant="ghost" onClick={() => onDismiss(p)}>Dismiss</Btn>
              <Btn kind="open" variant="ghost" onClick={() => onReview(p)}>Review and approve</Btn>
            </li>
          ))}
        </ul>
      </Section>
    </section>
  )
}
