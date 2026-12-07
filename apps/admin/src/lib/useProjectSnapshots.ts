/**
 * FILE: apps/admin/src/lib/useProjectSnapshots.ts
 * PURPOSE: Index GET /v1/admin/projects snapshot fields by project id for
 *          header/switcher chrome without duplicating setup checklist data.
 *          `?view=switcher` answers only these fields (MB-089); an older API
 *          ignores it and answers the full list, which has them too.
 */

import { useMemo } from 'react'
import { usePageData } from './usePageData'
import type { ProjectSnapshot } from './projectSnapshotTypes'

interface ProjectsListResponse {
  projects: ProjectSnapshot[]
}

export function useProjectSnapshots() {
  const { data, loading, error, reload } = usePageData<ProjectsListResponse>('/v1/admin/projects?view=switcher')

  const byId = useMemo(() => {
    const map = new Map<string, ProjectSnapshot>()
    for (const p of data?.projects ?? []) {
      map.set(p.id, p)
    }
    return map
  }, [data])

  return {
    byId,
    projects: data?.projects ?? [],
    loading,
    error,
    reload,
    ready: !loading && !error,
  }
}
