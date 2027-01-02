/**
 * FILE: apps/admin/src/lib/bugCounts.ts
 * PURPOSE: The way of this app's bugs in four numbers: open, being fixed, live, confirmed. Home's picture
 *          (ground/HomeGround) and the line on every page of the five steps (guide/StepLine, ADR 0176) count
 *          them here and open the same lists, so the two can never say different things.
 */

import type { JourneyStepId } from './navRegistry'
import { DONE_STATUS_HINT } from './doneWords'
import { openBugsOf, type HomeRelease } from './projectHome'

/** What promise health knows about the fixes shipped in its window (server `_shared/shipped-bugs.ts`). */
export interface ShippedBugs {
  windowDays: number | null
  detail?: Record<string, number | null> | null
}

/** Null is a count nobody has; never 0. */
export interface BugCounts {
  open: number | null
  fixing: number | null
  live: number | null
  confirmed: number | null
  /** Of the confirmed, those where the error only stayed away: nobody and no test looked. */
  quiet?: number | null
  /** The days that live and confirmed cover. */
  days: number | null
}

export type WayId = 'open' | 'fixing' | 'live' | 'confirmed'

export const WAY: ReadonlyArray<{ id: WayId; step: JourneyStepId; href: string; words: (n: number | null) => string; title?: (days: number) => string }> = [
  { id: 'open', step: 'catch', href: '/reports?status=open', words: (n) => (n === 1 ? 'open bug' : 'open bugs') },
  { id: 'fixing', step: 'fix', href: '/reports?status=fixing', words: () => 'being fixed' },
  { id: 'live', step: 'ship', href: '/reports?status=fixed', words: () => 'live, not tried', title: (days) => `Went live in the last ${days} days. Opens every live bug, older ones too.` },
  { id: 'confirmed', step: 'improve', href: '/reports?status=verified', words: () => 'confirmed', title: () => `${DONE_STATUS_HINT.verified} Opens every confirmed bug, older ones too.` },
]

export function bugCounts(waiting: HomeRelease['waiting'] | undefined, fixing: number | null | undefined, shipped: ShippedBugs | null | undefined): BugCounts {
  // A read that failed still sends the metric, with no detail; a second look that failed leaves its keys out.
  const got = (key: string): number | null => shipped?.detail?.[key] ?? null
  const notSeen = got('not_seen')
  const noChance = got('no_chance')
  // A goal leaves out the findings worked out from code (ADR 0143). The bugs lists these numbers open hold them, so
  // they count here: an app whose list had 10 live bugs said "1 live" (walk of 2026-12-27).
  const confirmed = got('confirmed')
  return {
    open: openBugsOf(waiting)?.total ?? null,
    // An older server does not count the bugs being fixed.
    fixing: fixing ?? null,
    live: notSeen === null || noChance === null ? null : notSeen + noChance + (got('from_code_live') ?? 0),
    confirmed: confirmed === null ? null : confirmed + (got('from_code_confirmed') ?? 0),
    ...(got('confirmed_quiet') === null ? {} : { quiet: got('confirmed_quiet') }),
    days: shipped?.windowDays ?? null,
  }
}

/** The number whose bugs are on the page: the list's own filter on Bugs, else the page's step. Check has none. */
export function wayHere(pathname: string, search: string, step: JourneyStepId | null): WayId | null {
  const status = pathname === '/reports' ? new URLSearchParams(search).get('status') : null
  const listed = status && WAY.find((w) => w.href === `/reports?status=${status}`)
  return (listed || WAY.find((w) => w.step === step))?.id ?? null
}

/** The step a bug just walked into: the furthest number that grew since the last look. Null: none did. An open bug
 *  comes from nowhere, and a number that fell (30 days went by) took no step. */
export function wayWalked(before: BugCounts | null, now: BugCounts): JourneyStepId | null {
  if (!before) return null
  const grew = WAY.slice(1).filter(({ id }) => before[id] !== null && now[id] !== null && now[id]! > before[id]!)
  return grew.at(-1)?.step ?? null
}
