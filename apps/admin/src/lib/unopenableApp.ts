/**
 * FILE: apps/admin/src/lib/unopenableApp.ts
 * PURPOSE: An address can name an app (`?project=`) that this account can't open: deleted, another
 *          team's, or made up. The console used to show another app instead, so a person could read
 *          and write in the wrong one. Now the address stays, and Layout shows components/AppNotOpen
 *          in place of the page. The answer comes from the account's own app list, so it is the same
 *          whether the app exists or not.
 */

import { useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { ACTIVE_PROJECT_QUERY_PARAM } from './activeProject'

interface Known {
  refused: ReadonlySet<string>
  /** The report whose page looked and found nothing: it has no app of its own to switch to. */
  lostReport: string | null
}

let known: Known = { refused: new Set(), lostReport: null }
const listeners = new Set<() => void>()

function publish(next: Partial<Known>): void {
  known = { ...known, ...next }
  for (const l of listeners) l()
}

/** The account's app list was read, and this app is not on it. */
export function markUnopenable(projectId: string): void {
  if (!known.refused.has(projectId)) publish({ refused: new Set([...known.refused, projectId]) })
}

/** The app is on the list after all (just made, or access was given). */
export function markOpenable(projectId: string): void {
  if (known.refused.has(projectId)) publish({ refused: new Set([...known.refused].filter((id) => id !== projectId)) })
}

/** One report's page found no such report. */
export function markReportLost(reportId: string): void {
  if (known.lostReport !== reportId) publish({ lostReport: reportId })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** One report's page finds its own app from the report and corrects the address, so it is asked first. */
const REPORT_ROUTE = /^\/reports\/([^/]+)\/?$/

/** Whether the address names an app this account can't open. */
export function useUnopenableApp(): boolean {
  const { pathname, search } = useLocation()
  const { refused, lostReport } = useSyncExternalStore(subscribe, () => known, () => known)
  const id = new URLSearchParams(search).get(ACTIVE_PROJECT_QUERY_PARAM)
  const reportId = REPORT_ROUTE.exec(pathname)?.[1]
  return id !== null && refused.has(id) && (reportId === undefined || reportId === lostReport)
}
