/**
 * FILE: apps/admin/src/components/NoTeam.tsx
 * PURPOSE: What a team page shows while no team is open. "No team" is said only when the teams were
 *          read: a failed or running read must not tell a person who has a team to pick one.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { GUEST_ROLE } from '../lib/orgPermissions'
import { usePageData } from '../lib/usePageData'
import { PageLoadError } from './PageLoadError'
import { PanelSkeleton } from './skeletons/PanelSkeleton'

/** `children`: the page's own words for a person without a team. */
export function NoTeam({ children }: { children: ReactNode }) {
  const { data, loading, error, reload } = usePageData<{ organizations: Array<{ id: string; role: string }> }>('/v1/org', { scope: 'none' })
  const failed = useRef(false)
  if (error) failed.current = true
  const teams = data?.organizations
  // The team switcher picks the team on a first read. After Retry here, nothing tells it to read again.
  useEffect(() => {
    if (failed.current && teams?.length) setActiveOrgIdSnapshot((teams.find((t) => t.role !== GUEST_ROLE) ?? teams[0]!).id)
  }, [teams])
  if (error && !data) return <PageLoadError resource="your teams" error={error} onRetry={reload} />
  if (loading) return <PanelSkeleton rows={5} label="Opening team" />
  return children
}
