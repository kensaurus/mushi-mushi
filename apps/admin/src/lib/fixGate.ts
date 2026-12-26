/**
 * FILE: apps/admin/src/lib/fixGate.ts
 * PURPOSE: Whether to offer "start a fix" on a bug (lead, 2026-12-18). The API refuses a viewer
 *          ("Viewers can't start or cancel fixes"); the console says who can in the button's place
 *          instead of a button that only gets refused (console placement rules: never a dead button).
 *
 *          The role is known only for the active app (useEntitlements). A bug of another app (All
 *          apps) keeps the button and the server decides: a wrong "you can't" is worse than one
 *          refused click. While the role loads, neither the button nor the line shows, so nothing
 *          flickers; a failed read keeps the button.
 */
import { useCallback } from 'react'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useEntitlements, type UseEntitlementsResult } from './useEntitlements'

export const FIX_VIEWER_LINE = 'Only an owner or member can start a fix'
/** On an open bug, once, for every button a viewer does not get (lib/reportWrite). */
export const BUG_VIEWER_LINE = `${FIX_VIEWER_LINE} or change this bug.`

/** 'can': offer it. 'viewer': show FIX_VIEWER_LINE instead. 'loading': show neither yet. */
export type FixGate = 'can' | 'viewer' | 'loading'

export function fixGateFor(
  projectId: string | null | undefined,
  activeProjectId: string | null,
  role: Pick<UseEntitlementsResult, 'projectRole' | 'loading' | 'error'>,
): FixGate {
  if (!projectId || projectId !== activeProjectId) return 'can'
  if (role.projectRole === 'viewer') return 'viewer'
  if (role.projectRole === null && role.loading && !role.error) return 'loading'
  return 'can'
}

/** {@link fixGateFor} for a bug of `projectId`. */
export function useFixGate(projectId: string | null | undefined): FixGate {
  const activeProjectId = useActiveProjectId()
  const { projectRole, loading, error } = useEntitlements()
  return fixGateFor(projectId, activeProjectId, { projectRole, loading, error })
}

/** For a list over several apps: whether to offer a change to one of them (false only for a known viewer). */
export function useMayChangeApp(): (projectId: string) => boolean {
  const activeProjectId = useActiveProjectId()
  const { projectRole, loading, error } = useEntitlements()
  return useCallback((projectId: string) => fixGateFor(projectId, activeProjectId, { projectRole, loading, error }) !== 'viewer', [activeProjectId, projectRole, loading, error])
}
