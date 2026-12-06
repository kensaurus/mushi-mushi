/**
 * FILE: apps/admin/src/lib/researchView.ts
 * PURPOSE: Pure helpers for the Research page: the tab a visit with no `?tab=` opens on.
 */

import type { ResearchStats, ResearchTabId } from '../components/research/ResearchStatsTypes'

/** A visit with no `?tab=`: search when ready, history when sessions exist, else overview for setup. */
export function resolveResearchLandingTab(stats: ResearchStats): ResearchTabId {
  if (
    stats.topPriority === 'firecrawl_not_configured' ||
    stats.topPriority === 'firecrawl_auth_failed' ||
    stats.topPriority === 'firecrawl_error' ||
    stats.topPriority === 'firecrawl_untested'
  ) {
    return 'overview'
  }
  if (stats.topPriority === 'ready_no_sessions' || stats.topPriority === 'unattached_snippets') return 'search'
  if (stats.sessions > 0) return 'history'
  return 'search'
}
