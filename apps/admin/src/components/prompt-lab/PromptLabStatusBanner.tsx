/**
 * FILE: apps/admin/src/components/prompt-lab/PromptLabStatusBanner.tsx
 * PURPOSE: Prompt Lab posture — thin dataset, A/B untested, promote ready, healthy.
 */

import { Btn } from '../ui'
import { StatusBannerShell } from '../StatusBannerShell'
import type { PromptLabStats, PromptLabTabId } from './PromptLabStatsTypes'

interface Props {
  stats: PromptLabStats
  onTab?: (tab: PromptLabTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function PromptLabStatusBanner({ stats, onTab, onRefresh, refreshing }: Props) {
  const projectLabel = stats.projectName ?? 'workspace'

  if (!stats.hasAnyProject) {
    return (
      <StatusBannerShell
        tone="info"
        title="No projects yet: AI prompts are idle"
        subtitle="Create a project before authoring prompt candidates."
        action={
          <Btn kind="open" to="/onboarding" size="sm" variant="ghost">Go to Setup</Btn>
        }
      />
    )
  }

  if (stats.topPriority === 'no_dataset') {
    return (
      <StatusBannerShell
        tone="warn"
        title={`The judge hasn't scored ${projectLabel}'s reports yet`}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Run the judge</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('dataset')}>
              Run the judge
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'untested_ab') {
    return (
      // A running test waiting for grades is work in progress, not a warning (blue, pulsing);
      // the subtitle names each step, so it cannot disagree with the "Steps with a test" tile.
      <StatusBannerShell
        tone="info"
        pulseDot
        title="Test running, waiting for its first grades"
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Open prompts</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('prompts')}>
              Open prompts
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'promote_ready') {
    return (
      <StatusBannerShell
        tone="ok"
        title="Candidate ready to promote"
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Review & promote</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('prompts')}>
              Review & promote
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'candidates_idle') {
    return (
      <StatusBannerShell
        tone="warn"
        title="Tests not started: 0% of traffic"
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Set traffic %</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('prompts')}>
              Set traffic %
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'ab_running') {
    return (
      <StatusBannerShell
        tone="info"
        pulseDot
        title="A/B tests in flight"
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">Monitor scores</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('prompts')}>
              Monitor scores
            </Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={`AI prompts healthy on ${projectLabel}`}
      subtitle={stats.topPriorityLabel}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            Refresh
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">View overview</Btn>
        ) : null
      }
    />
  )
}
