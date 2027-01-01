/**
 * FILE: apps/admin/src/lib/needsYouStore.ts
 * PURPOSE: What needs you in each app, as Home last said it or as the menu read it itself (lib/useMenuNeeds.ts). On
 *          Home the menu asks for nothing: it shows what Home published, so the two can never differ. Kept for this
 *          tab, per app, and forgotten when the signed-in user changes (supabase.ts). The four numbers of the step
 *          line (lib/bugCounts) are kept the same way.
 *
 *          No runtime imports: supabase.ts clears it, and must not import the hooks.
 */

import type { BugCounts } from './bugCounts'
import type { MenuNeed } from './homeList'

export interface NeedsSummary {
  needs: MenuNeed[]
  /** The list itself could not be read. */
  unread: boolean
  /** Some of the reads behind it failed: something may be missing. */
  partial: boolean
  /** Open security findings, also when nobody has to press anything for them. */
  securityOpen: number
}

const known = new Map<string, { summary: NeedsSummary; said: string; at: number }>()
const listeners = new Set<() => void>()

/** The same words again keep the same object, so nothing is drawn twice; only the time moves. */
export function publishNeeds(projectId: string, summary: NeedsSummary, at = Date.now()): void {
  const said = JSON.stringify(summary)
  const before = known.get(projectId)
  if (before?.said === said) {
    before.at = at
    return
  }
  known.set(projectId, { summary, said, at })
  for (const l of listeners) l()
}

export function subscribeNeeds(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Null: nothing read yet for this app. */
export function knownNeeds(projectId: string | null): NeedsSummary | null {
  return projectId ? (known.get(projectId)?.summary ?? null) : null
}

/** When the app's list was last read; 0 for never. */
export function needsReadAt(projectId: string): number {
  return known.get(projectId)?.at ?? 0
}

const ways = new Map<string, { way: BugCounts; said: string }>()

export function publishBugs(projectId: string, way: BugCounts): void {
  const said = JSON.stringify(way)
  if (ways.get(projectId)?.said === said) return
  ways.set(projectId, { way, said })
  for (const l of listeners) l()
}

/** Null: not counted yet for this app. */
export function knownBugs(projectId: string | null): BugCounts | null {
  return projectId ? (ways.get(projectId)?.way ?? null) : null
}

/** How many of a team's apps need you, as All apps last counted them. */
interface AppsCount {
  needing: number
  total: number
}

/** Older than this it may no longer be true, and the menu does not read it itself. */
const APPS_FRESH_MS = 10 * 60_000
const teams = new Map<string, AppsCount & { at: number }>()

export function publishAppsCount(orgId: string, { needing, total }: AppsCount, at: number): void {
  const before = teams.get(orgId)
  teams.set(orgId, { needing, total, at })
  if (before?.needing !== needing || before.total !== total) for (const l of listeners) l()
}

/** "8 of 9 need you"; null while All apps was not read lately. */
export function appsCountLine(orgId: string | null, now = Date.now()): string | null {
  const n = orgId ? teams.get(orgId) : undefined
  return n && n.needing > 0 && now - n.at < APPS_FRESH_MS ? `${n.needing} of ${n.total} need${n.needing === 1 ? 's' : ''} you` : null
}

export function forgetNeeds(): void {
  known.clear()
  ways.clear()
  teams.clear()
  for (const l of listeners) l()
}
