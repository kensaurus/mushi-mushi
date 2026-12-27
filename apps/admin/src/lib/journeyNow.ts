/**
 * FILE: apps/admin/src/lib/journeyNow.ts
 * PURPOSE: What waits in each of the five steps, in a few plain words, from the counts the menu
 *          already holds (useNavCounts and Layout's extras). It never reads anything itself. A count
 *          that is not known says nothing; a step is called clear only when the count was read.
 */

import type { JourneyStepId } from './navRegistry'
import type { NavBadgeExtras } from './navBadges'
import type { NavCounts } from './useNavCounts'

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** The lines that call a step clear. */
const CLEAR: ReadonlySet<string> = new Set(['Every bug is sorted', 'Nothing waits for you', 'Everything is read'])

/** A step is not clear while one of its pages has something: name the page instead of saying all is well. */
export function lineWithPages(line: string | null, pages: ReadonlyArray<{ label: string; count: number | null }>): string | null {
  const first = pages[0]
  if (!first || (line != null && !CLEAR.has(line))) return line
  const more = pages.length > 1 ? ` and ${pages.length - 1} more` : ''
  return first.count != null ? `${first.label}: ${first.count} to look at${more}` : `Look at ${first.label}${more}`
}

type Known = Pick<NavCounts, 'untriagedBacklog' | 'fixesNeedsYou' | 'fixesInFlight' | 'regressedActions' | 'slices'> & { ready: boolean }

export function journeyNow(counts: Known, extras: NavBadgeExtras): Record<JourneyStepId, string | null> {
  if (!counts.ready) return { catch: null, fix: null, check: null, ship: null, improve: null }
  const releases = counts.slices.releases
  const toRead = extras.signOffsWaiting
  return {
    catch:
      extras.openCriticalBugs > 0
        ? n(extras.openCriticalBugs, 'critical bug open', 'critical bugs open')
        : counts.untriagedBacklog > 0
          ? n(counts.untriagedBacklog, 'new bug to look at', 'new bugs to look at')
          : 'Every bug is sorted',
    fix:
      counts.fixesNeedsYou > 0
        ? n(counts.fixesNeedsYou, 'bug needs you', 'bugs need you')
        : counts.fixesInFlight > 0
          ? n(counts.fixesInFlight, 'being repaired', 'being repaired')
          : 'Nothing waits for you',
    check:
      counts.regressedActions > 0
        ? n(counts.regressedActions, 'thing stopped working', 'things stopped working')
        : toRead == null
          ? null
          : toRead > 0
            ? n(toRead, 'change to read', 'changes to read')
            : 'Everything is read',
    ship: releases && releases.draftCount > 0 ? n(releases.draftCount, 'release to publish', 'releases to publish') : null,
    improve: null,
  }
}
