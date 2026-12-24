/**
 * FILE: apps/admin/src/components/graph/GraphStatusBanner.tsx
 * PURPOSE: Similar bugs before there is a group: no app, no bug yet, or no two bugs that read alike.
 */

import { NoAppState } from '../NoAppState'
import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { GraphStats } from './GraphStatsTypes'

interface Props {
  stats: GraphStats
}

/** What stands in place of the groups while there are none. */
export function GraphStatusBanner({ stats }: Props) {
  const copy = usePageCopy('/graph')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'workspace'

  if (!stats.hasAnyProject) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="see which bugs belong together" />
    )
  }

  if (stats.topPriority === 'waiting_ingest' || !stats.hasIngest) {
    return (
      <StatusBannerShell
        tone="brand"
        title={
          `Waiting for the first bug on ${projectLabel}`
        }
        subtitle={
          stats.topPriorityLabel ??
          ('Send a test bug to see it here.')
        }
        action={
          <Btn kind="open" to={stats.topPriorityTo ?? '/onboarding?tab=verify'} size="sm" variant="ghost">{actions.verify ?? 'Send test report'}</Btn>
        }
      />
    )
  }

  // Bugs are here and none read alike.
  return (
    <StatusBannerShell
      tone="info"
      title="No two bugs read alike yet"
      subtitle="Mushi Mushi puts a new report beside the ones it reads like. Two or more make a group here."
      action={<Btn kind="open" to="/reports" size="sm" variant="ghost">{actions.reports ?? 'Open bugs'}</Btn>}
    />
  )
}
