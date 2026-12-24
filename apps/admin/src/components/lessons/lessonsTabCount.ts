/**
 * FILE: apps/admin/src/components/lessons/lessonsTabCount.ts
 * PURPOSE: The number on each Lessons tab. Outside review §4.11 (ADR 0075 batch 2):
 *          the header said "23 lessons in use" while the "Rules in use" tab said 2
 *          (its critical rules). A tab's number is the header's number for the same
 *          thing, or none: the rules tab shows how many are in use; the patterns tab
 *          shows how many are ready to promote, as the status line and its
 *          "Promote N" button say.
 */

import { rulesInUse, type LessonsStats, type LessonsTabId } from './LessonsStatsTypes'

export function lessonsTabCount(tab: LessonsTabId, stats: Pick<LessonsStats, 'activeLessons' | 'waitingApproval' | 'readyToPromote'>): number | undefined {
  if (tab === 'lessons') return rulesInUse(stats) || undefined
  if (tab === 'clusters') return stats.readyToPromote > 0 ? stats.readyToPromote : undefined
  return undefined
}
