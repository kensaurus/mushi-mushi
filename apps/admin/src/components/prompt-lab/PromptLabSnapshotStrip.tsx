/**
 * FILE: PromptLabSnapshotStrip.tsx
 * PURPOSE: The one line above the prompts: one recommendation in plain words with its button
 *          (promptRecommendation). The scoreboard below draws the shares and grades it speaks of.
 */

import { Btn, PageStatus } from '../ui'
import type { PromptRecommendation, PromptRecommendationAction } from './promptRecommendation'

interface Props {
  statsFetchedAt: string | null
  statsValidating?: boolean
  recommendation: PromptRecommendation
  /** Runs the recommendation's button. */
  onAction?: (action: PromptRecommendationAction) => void
}

export function PromptLabSnapshotStrip({ statsFetchedAt, statsValidating, recommendation, onAction }: Props) {
  return (
    <PageStatus
      ariaLabel="AI prompts status"
      tone={recommendation.tone}
      sentence={recommendation.sentence}
      action={
        recommendation.action && recommendation.actionLabel && onAction ? (
          <Btn kind="open" size="sm" variant={recommendation.tone === 'neutral' ? 'ghost' : 'primary'} onClick={() => onAction(recommendation.action!)} data-testid="prompt-lab-lead-action">
            {recommendation.actionLabel}
          </Btn>
        ) : undefined
      }
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
    />
  )
}
