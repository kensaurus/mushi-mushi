/**
 * FILE: apps/admin/src/lib/allAppsNeedYou.ts
 * PURPOSE: What needs you in all your apps, as one list (GET /v1/admin/needs-you), for a phone with "All apps"
 *          chosen: Fixes and Home. "All apps" is every app of the open team, as on Bugs.
 */

import type { FixQueueRow } from './fixQueue'
import type { RunEntry } from './needsYouRun'
import { usePhone } from './phone'
import { useProjectScopeMode } from './projectScope'
import { useFocusRefresh } from './useFocusRefresh'
import { usePageData } from './usePageData'
import { useSetupStatus } from './useSetupStatus'

export type AllAppsRow = Omit<FixQueueRow, 'attempt'> & { project_id: string; project_name: string | null }

export interface AllAppsNeedYou {
  needs_you: AllAppsRow[]
  /** Wait for somebody too, in apps where this person may only look. */
  look_only: AllAppsRow[]
  working: AllAppsRow[]
  /** The newest shipped ones; `at` is when. */
  done: AllAppsRow[]
  counts: { needs_you: number; look_only: number; working: number; done: number }
  /** A read behind the list failed or was cut: bugs can be missing. */
  incomplete: boolean
}

/** Home and Fixes show this list: on a phone, with "All apps" chosen. With one app (or none) that app's own page says more. */
export function useShowsAllApps(): boolean {
  const phone = usePhone()
  const allApps = useProjectScopeMode() === 'all'
  const setup = useSetupStatus(null)
  return phone && allApps && !(setup.resolved && (setup.data?.projects ?? []).length < 2)
}

export function useAllAppsNeedYou() {
  const read = usePageData<AllAppsNeedYou>('/v1/admin/needs-you', { scope: 'enumeration' })
  // No one app to listen to: read again on the way back to the page, and once a minute.
  useFocusRefresh(read.reload, { intervalMs: 60_000 })
  return read
}

/** The run through these bugs crosses apps: each keeps its own. */
export const runOf = (rows: readonly AllAppsRow[]): RunEntry[] => rows.map((r) => ({ reportId: r.report_id, projectId: r.project_id }))

/** Shipped today, by the clock of this phone. `more`: the answer was cut inside today, so there are more than these. */
export function shippedToday(data: Pick<AllAppsNeedYou, 'done' | 'counts'>, now = new Date()): { rows: AllAppsRow[]; more: boolean } {
  const rows = data.done.filter((r) => r.at && new Date(r.at).toDateString() === now.toDateString())
  return { rows, more: rows.length > 0 && rows.length === data.done.length && data.done.length < data.counts.done }
}
