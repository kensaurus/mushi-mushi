/**
 * FILE: apps/admin/src/lib/signOffCountsStore.ts
 * PURPOSE: The last held-fix counts Home or Sign-offs read, per app, for the sidebar's Sign-offs
 *          badge (useSignOffCounts.ts). The sidebar asks for nothing itself (a read on every page
 *          put pages over the 12-call first-load budget, check:page-layout C5).
 *
 *          Kept in this tab's sessionStorage too (completion review 2026-12-14: the badge went blank
 *          after a reload until Home or Sign-offs was opened again). A stored count older than
 *          SIGN_OFF_COUNTS_TTL_MS is dropped when the tab reloads, so the badge then waits for a new
 *          read rather than show an old number. Cleared when the signed-in user changes
 *          (supabase.ts), like the pages' last answers.
 *
 *          No runtime imports: supabase.ts clears it, and must not import the hooks.
 */

import type { HeldCounts } from './heldCounts'

/** @internal How long a count read before a reload is still shown after it. Exported for tests. */
export const SIGN_OFF_COUNTS_TTL_MS = 15 * 60_000
/** @internal Exported for tests. */
export const SIGN_OFF_COUNTS_STORAGE_KEY = 'mushi:sign-off-counts:v1'

type Stored = Record<string, { counts: HeldCounts; at: number }>

const known = new Map<string, HeldCounts>()
const readAt = new Map<string, number>()
const listeners = new Set<() => void>()
let hydrated = false

/** Once per page load: the counts this tab stored before a reload, while still fresh. */
function hydrate(): void {
  if (hydrated) return
  hydrated = true
  try {
    const raw = window.sessionStorage.getItem(SIGN_OFF_COUNTS_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (!parsed || typeof parsed !== 'object') return
    const now = Date.now()
    for (const [projectId, entry] of Object.entries(parsed as Stored)) {
      if (!entry || typeof entry.at !== 'number' || !entry.counts || typeof entry.counts.unreviewed !== 'number') continue
      if (now - entry.at > SIGN_OFF_COUNTS_TTL_MS) continue
      known.set(projectId, entry.counts)
      readAt.set(projectId, entry.at)
    }
  } catch {
    // sessionStorage blocked (Safari private mode, no frame) or unreadable: the badge waits for a read.
  }
}

function persist(): void {
  const out: Stored = {}
  for (const [projectId, counts] of known) out[projectId] = { counts, at: readAt.get(projectId) ?? Date.now() }
  try {
    if (known.size) window.sessionStorage.setItem(SIGN_OFF_COUNTS_STORAGE_KEY, JSON.stringify(out))
    else window.sessionStorage.removeItem(SIGN_OFF_COUNTS_STORAGE_KEY)
  } catch {
    // Storage full or blocked: the badge still works for this page load.
  }
}

function notify(): void {
  for (const l of listeners) l()
}

/** Home's and Sign-offs' newest counts for an app, for the sidebar badge. */
export function publishSignOffCounts(projectId: string, counts: HeldCounts): void {
  hydrate()
  if (known.get(projectId) === counts) return
  known.set(projectId, counts)
  readAt.set(projectId, Date.now())
  persist()
  notify()
}

export function subscribeSignOffCounts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The newest counts for this app in this tab; null before Home or Sign-offs read them. Same object until a new read. */
export function knownSignOffCounts(projectId: string | null): HeldCounts | null {
  hydrate()
  return projectId ? (known.get(projectId) ?? null) : null
}

/** The signed-in user changed or signed out: one user's counts never show for another. */
export function forgetSignOffCounts(): void {
  hydrated = true
  known.clear()
  readAt.clear()
  persist()
  notify()
}
