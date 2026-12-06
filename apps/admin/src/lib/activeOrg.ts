/**
 * FILE: apps/admin/src/lib/activeOrg.ts
 * PURPOSE: Single source of truth for the active organization/team context.
 *
 * Tab-scoped (UW-3, 2026-12-06): each browser tab keeps its own team (sessionStorage); localStorage
 * only seeds a NEW tab. Before, a second tab on Solo Boss wrote the shared team and the first tab's
 * next request went out with it: /onboarding of a new app in another team went to "Project not
 * found", and the two tabs could switch each other back and forth.
 */

import { useSyncExternalStore } from 'react'

/** @internal Exported for tests only. */
export const ACTIVE_ORG_STORAGE_KEY = 'mushi:active_org_id'
export const ACTIVE_ORG_QUERY_PARAM = 'org'
/** @internal Exported for tests only. This tab's team. */
export const TAB_ORG_STORAGE_KEY = 'mushi:tab_org_id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isValidOrgId(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function clearActiveOrg(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY)
    window.sessionStorage.removeItem(TAB_ORG_STORAGE_KEY)
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_ORG_EVENT, { detail: { orgId: null } }))
}

const ACTIVE_ORG_EVENT = 'mushi:active-org-change'
const SERVER_SNAPSHOT = '__server__'

/** This tab's team, else the last team any tab used (the seed for a new tab). */
function readStorage(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const tab = window.sessionStorage.getItem(TAB_ORG_STORAGE_KEY)
    if (isValidOrgId(tab)) return tab
    return window.localStorage.getItem(ACTIVE_ORG_STORAGE_KEY)
  } catch {
    return null
  }
}

export function getActiveOrgIdSnapshot(): string | null {
  const raw = readStorage()
  if (!raw) return null
  if (!isValidOrgId(raw)) {
    try {
      window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY)
    } catch {
      // ignore
    }
    return null
  }
  return raw
}

export function setActiveOrgIdSnapshot(orgId: string): void {
  if (typeof window === 'undefined') return
  // Same idempotence guard as setActiveProjectIdSnapshot: redundant writes
  // must not fire the event, or every usePageData hook cache-busts for a
  // no-op change (see the report-detail refresh-loop bug).
  if (getActiveOrgIdSnapshot() === orgId) return
  try {
    window.sessionStorage.setItem(TAB_ORG_STORAGE_KEY, orgId)
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, orgId)
  } catch {
    // Storage-disabled environments still get the URL param.
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_ORG_EVENT, { detail: { orgId } }))
}

/** @internal Exported for tests only. */
export function subscribeActiveOrg(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  // Only this tab's own changes: another tab writing its team (a 'storage' event) must not re-scope
  // this one (UW-3).
  const onActiveOrg = () => listener()
  window.addEventListener(ACTIVE_ORG_EVENT, onActiveOrg)
  return () => {
    window.removeEventListener(ACTIVE_ORG_EVENT, onActiveOrg)
  }
}

export function useActiveOrgSignal(): string {
  return useSyncExternalStore(
    subscribeActiveOrg,
    () => getActiveOrgIdSnapshot() ?? '',
    () => SERVER_SNAPSHOT,
  )
}
