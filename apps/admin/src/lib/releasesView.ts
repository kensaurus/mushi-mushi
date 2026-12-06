/**
 * FILE: apps/admin/src/lib/releasesView.ts
 * PURPOSE: Pure helpers for the Releases page: the tab a visit with no `?tab=` opens on.
 */

import type { ReleasesStats, ReleasesTabId } from '../components/releases/ReleasesStatsTypes'

/** A visit with no `?tab=`: land on the tab that matches release posture. */
export function resolveReleasesLandingTab(stats: ReleasesStats): ReleasesTabId {
  if (stats.topPriority === 'drafts_pending') return 'drafts'
  if (stats.topPriority === 'ready_to_draft' || stats.topPriority === 'no_releases') return 'draft'
  if (stats.topPriority === 'healthy' && stats.publishedCount > 0) return 'published'
  return 'overview'
}
