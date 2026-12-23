/**
 * FILE: apps/admin/src/lib/bugListUrl.ts
 * PURPOSE: The addresses of Bugs with a bug open beside the list. The open bug is the path
 *          (`/reports/:id`) and the list's filters stay in the query, so a refresh, Back and a link sent
 *          to a colleague all show the same list and the same bug. The link "Copy link" gives is the
 *          short one (lib/reportUrl.ts reportPermalink).
 */

import { isValidProjectId } from './activeProject'

/** Params that belong to one moment on the list or to one bug, not to the list's filters. */
const NOT_THE_LIST = ['preview', 'import', 'file', 'view', 'skill', 'from'] as const

function listParams(search: URLSearchParams | string): URLSearchParams {
  const next = new URLSearchParams(search)
  for (const key of NOT_THE_LIST) next.delete(key)
  return next
}

const withQuery = (path: string, params: URLSearchParams) => (params.size > 0 ? `${path}?${params}` : path)

/** The list, with the filters it had. */
export function bugListPath(search: URLSearchParams | string): string {
  return withQuery('/reports', listParams(search))
}

/** One bug, opened from the list with these filters. */
export function openBugPath(id: string, search: URLSearchParams | string, projectId?: string | null): string {
  const params = listParams(search)
  if (isValidProjectId(projectId)) params.set('project', projectId!)
  return withQuery(`/reports/${encodeURIComponent(id)}`, params)
}
