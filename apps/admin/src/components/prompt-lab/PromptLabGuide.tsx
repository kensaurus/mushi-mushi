/**
 * How prompt tuning works, in the page's help panel.
 */

import { Link } from 'react-router-dom'
import { FeatureExplainPanel } from '../FeatureExplainPanel'
import { WorkflowStageRow } from '../workflow/WorkflowStageRow'
import {
  PROMPT_LAB_EXPLAINER_SUMMARY,
  PROMPT_LAB_WORKFLOW,
  PROMPT_STAGE_PLAIN,
} from '../../lib/promptLabExplainer'
import { promptLabStageOverlay } from '../../lib/guideLiveOverlay'
import type { PromptLabStats } from './PromptLabStatsTypes'

interface Props {
  stats: Pick<
    PromptLabStats,
    | 'datasetTotal'
    | 'candidatePrompts'
    | 'abTestingCount'
    | 'promoteReadyCount'
    | 'topPriority'
  >
}

export function PromptLabGuide({ stats }: Props) {
  return (
    <FeatureExplainPanel
      title="How prompt tuning works"
      summary={PROMPT_LAB_EXPLAINER_SUMMARY}
    >
      <div className="space-y-1">
        {PROMPT_LAB_WORKFLOW.map((step, i) => {
          const overlay = promptLabStageOverlay(step.id, stats)
          return (
            <WorkflowStageRow
              key={step.id}
              id={step.id}
              shortLabel={step.label}
              metric={overlay.metric ?? `${i + 1}`}
              posture={overlay.posture}
              plain={step.plain}
            />
          )
        })}
      </div>
      <div>
        <p className="mb-1 text-3xs font-semibold text-fg-secondary">
          Pipeline stages
        </p>
        <ul className="list-disc pl-4 space-y-0.5 text-xs text-fg-muted">
          {Object.entries(PROMPT_STAGE_PLAIN).map(([key, plain]) => (
            <li key={key}>
              <span className="text-fg-secondary">{key}</span> — {plain}
            </li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-fg-faint">
        Eval scores come from{' '}
        <Link to="/judge" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
          Judge
        </Link>
        . Every approval goes in the audit log.
      </p>
    </FeatureExplainPanel>
  )
}
