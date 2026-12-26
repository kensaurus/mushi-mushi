/**
 * FILE: apps/admin/src/components/pipeline/useMayChangeApps.ts
 * PURPOSE: Whether you may change an app, for a page that shows several (the Workers tab, a worker
 *          key's apps). False only for an app you are known to only view: the server refuses a key for
 *          it and any change of its queues. While the roles load, or fail to, the answer is yes.
 */

import { useCallback } from 'react'
import { useEntitlements } from '../../lib/useEntitlements'
import { useProjectSnapshots } from '../../lib/useProjectSnapshots'
import { useActiveProjectId } from '../ProjectSwitcher'
import { canChangeProject } from '../projects/project-models'

export function useMayChangeApps(): (projectId: string) => boolean {
  const activeId = useActiveProjectId()
  const { canEditProject } = useEntitlements()
  const { byId } = useProjectSnapshots()
  return useCallback(
    (projectId: string) => {
      if (projectId === activeId && !canEditProject) return false
      const app = byId.get(projectId)
      return !app || canChangeProject({ organization_role: app.organization_role ?? null })
    },
    [activeId, canEditProject, byId],
  )
}
