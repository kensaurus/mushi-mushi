/**
 * FILE: apps/admin/src/lib/activeOrg.ts
 * PURPOSE: Single source of truth for the active organization/team context.
 */

import { useSyncExternalStore } from 'react'

/** @internal Exported for tests only. */
export const ACTIVE_ORG_STORAGE_KEY = 'mushi:active_org_id'
export const ACTIVE_ORG_QUERY_PARAM = 'org'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isValidOrgId(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/**
 * The team THIS tab is on, once another tab of the browser has switched the shared value.
 *
 * The active team lives in localStorage, which every tab shares, so a team switch in one tab
 * used to re-scope every other tab: their next requests left with the other tab's
 * X-Mushi-Org-Id and the page became "Project not found" (UW-3, 2026-12-06). When the other tab
 * changes it, a tab that is on an app or a team (`?project=` or `?org=` in its URL) keeps the
 * team it had; it follows the shared value again once it picks a team itself. A tab with neither
 * follows the shared value as before. Per page load: a reload starts from the shared value and
 * its URL decides from there.
 */
let tabOrgId: string | null = null

function tabIsScoped(): boolean {
  try {
    const q = new URLSearchParams(window.location.search)
    return UUID_RE.test(q.get('project') ?? '') || UUID_RE.test(q.get(ACTIVE_ORG_QUERY_PARAM) ?? '')
  } catch {
    return false
  }
}

if (typeof window !== 'undefined') {
  // Registered before any subscriber, so React reads this tab's team when it re-renders.
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== ACTIVE_ORG_STORAGE_KEY || tabOrgId) return
    if (isValidOrgId(event.oldValue) && event.oldValue !== event.newValue && tabIsScoped()) {
      tabOrgId = event.oldValue
    }
  })
}

export function clearActiveOrg(): void {
  if (typeof window === 'undefined') return
  tabOrgId = null
  try {
    window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY)
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_ORG_EVENT, { detail: { orgId: null } }))
}

export const ACTIVE_ORG_EVENT = 'mushi:active-org-change'
const SERVER_SNAPSHOT = '__server__'

function readStorage(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(ACTIVE_ORG_STORAGE_KEY)
  } catch {
    return null
  }
}

export function getActiveOrgIdSnapshot(): string | null {
  if (tabOrgId) return tabOrgId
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
  // This tab's own choice: it becomes the shared default too (new tabs start from it).
  if (tabOrgId) tabOrgId = orgId
  try {
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, orgId)
  } catch {
    // Storage-disabled environments still get the URL param.
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_ORG_EVENT, { detail: { orgId } }))
}

/** @internal Exported for tests only. */
export function subscribeActiveOrg(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onActiveOrg = () => listener()
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACTIVE_ORG_STORAGE_KEY) listener()
  }
  window.addEventListener(ACTIVE_ORG_EVENT, onActiveOrg)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(ACTIVE_ORG_EVENT, onActiveOrg)
    window.removeEventListener('storage', onStorage)
  }
}

export function useActiveOrgSignal(): string {
  return useSyncExternalStore(
    subscribeActiveOrg,
    () => getActiveOrgIdSnapshot() ?? '',
    () => SERVER_SNAPSHOT,
  )
}
