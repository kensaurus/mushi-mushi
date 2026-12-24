/**
 * FILE: apps/admin/src/components/qa-coverage/QaCoverageStatsTypes.ts
 * PURPOSE: Scheduled tests stats (GET …/qa-coverage/stats): the page reads pendingRuns.
 */

type QaCoverageTopPriority =
  | 'no_project'
  | 'no_stories'
  | 'failing'
  | 'pending'
  | 'no_runs'
  | 'disabled_all'
  | 'healthy'

export interface QaCoverageStats {
  hasAnyProject: boolean
  projectId: string | null
  projectName: string | null
  totalStories: number
  enabledStories: number
  disabledStories: number
  passingStories: number
  failingStories: number
  noDataStories: number
  avgPassRatePct: number | null
  totalRuns24h: number
  pendingRuns: number
  lastRunAt: string | null
  topFailingStoryId: string | null
  topFailingStoryName: string | null
  topFailingPassRatePct: number | null
  topPriority: QaCoverageTopPriority
  topPriorityLabel: string | null
  topPriorityTo: string | null
}
