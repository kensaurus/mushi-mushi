/**
 * FILE: apps/admin/src/lib/countVisits.ts
 * PURPOSE: The app's "Count visits" switch in the console: its address, its
 *          read, and where to change it. The server does the refusing
 *          (packages/server/supabase/functions/_shared/count-visits.ts).
 */
import { usePageData } from './usePageData'

export interface CountVisitsState {
  visits: boolean
  /** False when visits are off, or product events alone are. */
  productEvents: boolean
  canEdit: boolean
}

export const countVisitsPath = (projectId: string) => `/v1/admin/projects/${projectId}/count-visits`

/** The switch itself, a line of its own on the app's page. */
export const countVisitsAnchor = (projectId: string) => `count-visits-${projectId}`
export const countVisitsHref = (projectId: string) => `/projects?project=${projectId}&tab=list#${countVisitsAnchor(projectId)}`

/**
 * What is switched off for this app. Unknown (loading, or a failed read) is
 * "not off": a page must not claim a switch it has not read.
 */
export function useCountVisitsOff(projectId: string | null | undefined): { visitsOff: boolean; eventsOff: boolean } {
  const { data } = usePageData<CountVisitsState>(projectId ? countVisitsPath(projectId) : null)
  return { visitsOff: data?.visits === false, eventsOff: data?.productEvents === false }
}
