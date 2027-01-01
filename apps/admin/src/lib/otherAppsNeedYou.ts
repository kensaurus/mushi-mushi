/**
 * FILE: apps/admin/src/lib/otherAppsNeedYou.ts
 * PURPOSE: Home on a phone names what needs you in your other apps (docs/execplans/console-on-the-phone.md,
 *          item 4) and opens the list of all apps (lib/allAppsNeedYou). The counts are the app switcher's (GET /v1/admin/needs-you/counts), so both say the same.
 */

import type { NeedsYouItem } from './projectHome'
import { usePageData } from './usePageData'

export const NEEDS_YOU_COUNTS_PATH = '/v1/admin/needs-you/counts'

/** Per app; `read_only` names the ones this person cannot decide in (an older server does not say). */
export interface NeedsYouCounts {
  counts: Record<string, number>
  read_only?: string[]
}

/** The apps where somebody waits for this person. */
function mine(answer: NeedsYouCounts | null | undefined): Record<string, number> {
  return Object.fromEntries(Object.entries(answer?.counts ?? {}).filter(([id]) => !answer?.read_only?.includes(id)))
}

/** What needs this person in all their apps. */
export function needsYouEverywhere(answer: NeedsYouCounts): number {
  return Object.values(mine(answer)).reduce((sum, n) => sum + n, 0)
}

/** @internal Exported for tests. Null when nothing waits elsewhere, or the counts could not be read. */
export function otherAppsRow(answer: NeedsYouCounts | null | undefined, here: string | null, apps: ReadonlyArray<{ project_id: string; project_name: string }>): NeedsYouItem | null {
  const waiting = Object.entries(mine(answer)).filter(([id, n]) => id !== here && n > 0)
  if (waiting.length === 0) return null
  const n = waiting.reduce((sum, [, c]) => sum + c, 0)
  const bugs = `${n.toLocaleString('en-US')} ${n === 1 ? 'bug needs' : 'bugs need'} your decision in`
  const only = waiting.length === 1 ? waiting[0]![0] : null
  const name = only ? apps.find((a) => a.project_id === only)?.project_name : null
  return {
    id: 'gate_other_apps',
    impact: 60,
    text: name ? `${bugs} ${name}.` : `${bugs} ${waiting.length} other ${waiting.length === 1 ? 'app' : 'apps'}.`,
    action: only ? { label: 'Open Fixes', to: `/fixes?project=${encodeURIComponent(only)}` } : { label: 'Open Fixes', to: '/fixes?apps=all' },
  }
}

/** `wanted` false reads nothing. */
export function useOtherAppsRow(wanted: boolean, here: string | null, apps: ReadonlyArray<{ project_id: string; project_name: string }>): NeedsYouItem | null {
  const { data } = usePageData<NeedsYouCounts>(wanted && apps.length > 1 ? NEEDS_YOU_COUNTS_PATH : null, { scope: 'enumeration' })
  return wanted ? otherAppsRow(data, here, apps) : null
}
