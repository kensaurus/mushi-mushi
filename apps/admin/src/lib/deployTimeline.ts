/**
 * FILE: apps/admin/src/lib/deployTimeline.ts
 * PURPOSE: Words for Releases' deploy list (components/releases/DeployTimeline.tsx, server
 *          _shared/deploy-timeline.ts). The server lists the newest 40 deploys and counts the rest
 *          (`moreDeploys`), so the list's button says how many of the total it holds.
 */

import { pluralizeWithCount } from './format'

/** Deploy rows shown before "Show older deploys". */
export const DEPLOY_FIRST_ROWS = 6

/**
 * The "older deploys" button. "Show 34 older deploys" under "Deploys, last 30 days (139)" read as
 * the whole list (console walk r8, 2026-12-11, #9): it says how many the list holds.
 */
export function olderDeploysLabel(listed: number, more: number, firstRows = DEPLOY_FIRST_ROWS): string {
  const hidden = Math.max(0, listed - firstRows)
  const words = pluralizeWithCount(hidden, 'older deploy', 'older deploys')
  return more > 0 ? `Show ${words} (the newest ${listed} of ${listed + more} are listed)` : `Show ${words}`
}
