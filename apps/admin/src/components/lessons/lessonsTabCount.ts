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

/** The page's line about right now: only what the tabs count too. `candidateClusters` also holds bugs seen once. */
export function lessonsNow(stats: Pick<LessonsStats, 'activeLessons' | 'waitingApproval' | 'readyToPromote'>): string {
  const inUse = rulesInUse(stats)
  const wait = (stats.waitingApproval ?? 0) + stats.readyToPromote
  return `${inUse} ${inUse === 1 ? 'rule' : 'rules'} in use, ${wait === 0 ? 'none waits for you' : `${wait} new ${wait === 1 ? 'one waits' : 'ones wait'} for you`}`
}
