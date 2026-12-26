/**
 * Visible Atlas tab guide for the Explore codebase page.
 */

import { Link } from 'react-router-dom'
import { EXPLORE_ATLAS_TABS, EXPLORE_EXPLAINER_SUMMARY } from '../../lib/exploreExplainer'
import { FeatureExplainPanel } from '../FeatureExplainPanel'
import { WorkflowStageRow } from '../workflow/WorkflowStageRow'
import { exploreTabOverlay } from '../../lib/guideLiveOverlay'
import type { ExploreStats, ExploreTopPriority } from './ExploreStatsTypes'

interface Props {
  /** False for a viewer: no way to connect the repo. */
  mayChange?: boolean
  topPriority?: ExploreTopPriority
  stats?: Pick<
    ExploreStats,
    'indexedFiles' | 'symbolCount' | 'topPriority' | 'codebaseIndexEnabled' | 'codeIndexUse'
  >
}

export function ExploreAtlasGuide({ topPriority, stats, mayChange = true }: Props) {
  const needsGuidance =
    topPriority === 'not_enabled' ||
    topPriority === 'empty' ||
    topPriority === 'error' ||
    topPriority === 'no_project' ||
    topPriority === 'indexing'

  const live = stats ?? {
    indexedFiles: 0,
    symbolCount: 0,
    topPriority: topPriority ?? 'ready',
    codebaseIndexEnabled: false,
  }

  return (
    <FeatureExplainPanel
      title="What each Explore tab does"
      summary={EXPLORE_EXPLAINER_SUMMARY}
      defaultOpen={needsGuidance}
    >
      <div className="space-y-1">
        {EXPLORE_ATLAS_TABS.map((tab) => {
          const overlay = exploreTabOverlay(tab.id, live)
          return (
            <WorkflowStageRow
              key={tab.id}
              id={tab.id}
              shortLabel={tab.label}
              metric={overlay.metric}
              posture={overlay.posture}
              plain={tab.plain}
              actionLine={overlay.actionLine ?? tab.whenToUse}
            />
          )
        })}
      </div>
      <p className="text-xs text-fg-secondary">
        Index not working? Open the{' '}
        <Link to="/explore?tab=index" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
          Index
        </Link>{' '}
        tab
        {mayChange && (
          <>
            {' '}or connect your repo on{' '}
            <Link to="/connect" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
              Connect
            </Link>
          </>
        )}
        .
      </p>
    </FeatureExplainPanel>
  )
}
