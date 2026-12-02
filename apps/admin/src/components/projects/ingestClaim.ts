/**
 * FILE: ingestClaim.ts
 * PURPOSE: Words for the Manage apps report counts.
 *
 * OVERVIEW:
 * projectsWithReports is how many apps have received at least one real report.
 * neverIngestedCount === 0 is the same fact said the other way: none is missing
 * that report. It does not mean those apps are ingesting right now, and it does
 * not mean the reports are recent.
 *
 * USAGE:
 * The snapshot figure, the overview all-clear card, the advanced hero, and the
 * page help on /projects.
 */

import type { ProjectsStats } from './types'

/**
 * Page help "How to use", the only copy of it (lib/copy.ts has no /projects override).
 * The strip counts apps with reports; it does not name apps ingesting now. The keys
 * sentence names the "SDK connected" and "Active keys" figures.
 */
export const PROJECTS_HELP_HOW_TO_USE =
  'Use Your apps to switch context, mint keys, and read per-app health. The KPI strip shows how many apps have received a report and how many reports arrived in the last 24 hours. For keys, it shows how many apps have an SDK key that checked in, how many keys are active, and how many were never seen.'

/** Snapshot and hero label for projectsWithReports. Not "Ingesting". */
export const APPS_WITH_REPORTS_LABEL = 'With reports'

/** Hint under the "With reports" figure. Zero is not "0 never received a report". */
export function appsWithReportsHint(
  stats: Pick<ProjectsStats, 'projectCount' | 'neverIngestedCount'>,
): string {
  if (stats.projectCount === 0) return 'No apps yet'
  if (stats.neverIngestedCount === 0) return 'Every app has received a report'
  return `${stats.neverIngestedCount} never received a report`
}

/** Hero metric. Counts apps that have received a report, not apps ingesting now. */
export function appsWithReportsMetric(
  stats: Pick<ProjectsStats, 'projectCount' | 'projectsWithReports' | 'activeKeyCount'>,
): string {
  if (stats.projectCount === 0) return '0 projects'
  return `${stats.projectsWithReports}/${stats.projectCount} with reports · ${stats.activeKeyCount} keys`
}

/**
 * Overview card when every app has received a report and nothing is stuck.
 * The 24h clause cites reportsLast24h. It never says every app has recent reports.
 */
export function projectsAllClearCopy(
  stats: Pick<ProjectsStats, 'reportsLast24h'>,
): { title: string; description: string } {
  const recent = stats.reportsLast24h
  const recentClause =
    recent === 0
      ? 'No reports in the last 24 hours'
      : `${recent} report${recent === 1 ? '' : 's'} in the last 24 hours`
  return {
    title: 'All apps have received a report',
    description: `${recentClause}, nothing stuck.`,
  }
}
