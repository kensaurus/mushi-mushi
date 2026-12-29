/**
 * FILE: apps/admin/src/lib/useWaitingSetupPlan.ts
 * PURPOSE: The setup plan that waits for this app's person (ADR 0170), so Set up can show it where they
 *          are. Read again when they come back to the page: a plan is usually sent from an editor.
 */

import { useEffect } from 'react'
import { APPROVALS_PATH, type Approval } from './approvals'
import { usePageData } from './usePageData'

export interface WaitingSetupPlan {
  plan: Approval | null
  reload: () => void
}

/** The server keeps one waiting plan per app; the list holds every app of the person. */
export function waitingSetupPlan(approvals: readonly Approval[] | undefined, projectId: string): Approval | null {
  return approvals?.find((a) => a.kind === 'settings_setup' && a.status === 'pending' && a.projectId === projectId && Date.parse(a.expiresAt) > Date.now()) ?? null
}

export function useWaitingSetupPlan(projectId: string | null): WaitingSetupPlan {
  // Without this list Set up still works, and "Waiting for your OK" says what is wrong with it.
  const { data, reload } = usePageData<{ approvals?: Approval[] }>(projectId ? `${APPROVALS_PATH}?status=pending` : null)
  useEffect(() => {
    if (!projectId) return
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [projectId, reload])
  return { plan: projectId ? waitingSetupPlan(data?.approvals, projectId) : null, reload }
}
