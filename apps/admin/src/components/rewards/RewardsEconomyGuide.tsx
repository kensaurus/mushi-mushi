/**
 * How points flow, in the page's help panel.
 */

import { FeatureExplainPanel } from '../FeatureExplainPanel'
import { WorkflowStageRow } from '../workflow/WorkflowStageRow'
import {
  REWARDS_ECONOMY_CONCEPTS,
  REWARDS_EXPLAINER_SUMMARY,
} from '../../lib/rewardsExplainer'
import { rewardsConceptOverlay } from '../../lib/guideLiveOverlay'
import type { RewardsStats } from './types'

interface Props {
  stats: Pick<RewardsStats, 'topPriority' | 'enabledRulesCount'>
}

export function RewardsEconomyGuide({ stats }: Props) {
  const live = {
    topPriority: stats.topPriority,
    openRules: stats.enabledRulesCount,
  }

  return (
    <FeatureExplainPanel
      title="How points flow"
      summary={REWARDS_EXPLAINER_SUMMARY}
    >
      <div className="grid gap-1 sm:grid-cols-2">
        {REWARDS_ECONOMY_CONCEPTS.map((concept) => {
          const overlay = rewardsConceptOverlay(concept.id, live)
          return (
            <WorkflowStageRow
              key={concept.id}
              id={concept.id}
              shortLabel={concept.label}
              metric={overlay.metric}
              posture={overlay.posture}
              plain={concept.plain}
            />
          )
        })}
      </div>
    </FeatureExplainPanel>
  )
}
