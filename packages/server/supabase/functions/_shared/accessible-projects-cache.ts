/**
 * FILE: packages/server/supabase/functions/_shared/accessible-projects-cache.ts
 * PURPOSE: Each user's accessible project ids, kept per worker for 30 s (MB-089).
 *
 * Every project-scoped console call asks "which projects can this user see?"
 * (project-access.ts accessibleProjectIds). Since 2026-12-06 that is one RPC, but
 * it still ran on every call of every page load and poll. Reads keep the answer
 * for ACCESSIBLE_PROJECTS_CACHE_MS, the same window userCanAccessProject keeps an
 * "allowed" answer (api/shared.ts).
 *
 * Writes never use it: a changing request (request-write-scope.ts) reads afresh,
 * so a removed member or a lowered role takes effect on writes at once. A fresh
 * read also replaces the kept answer. A console write on this worker forgets
 * every kept answer (auth.ts jwtAuth, console-write-hooks.ts), so a project created, an invitation
 * accepted or a member removed shows on this worker's next read; another worker
 * follows within the TTL. Only complete answers are kept: a lenient read that
 * failed part-way is never cached.
 *
 * Dependency-free so auth.ts can import it without growing other functions.
 */

import { createTtlCache } from './ttl-cache.ts'
import { onConsoleWrite } from './console-write-hooks.ts'

export const ACCESSIBLE_PROJECTS_CACHE_MS = 30_000

const cache = createTtlCache<readonly string[]>(ACCESSIBLE_PROJECTS_CACHE_MS, 2_000)
onConsoleWrite(() => cache.clear())

/** A kept answer for `userId`, or null. Callers must not use it inside a write request. */
export function keptAccessibleProjects(userId: string, now?: number): string[] | null {
  const hit = cache.get(userId, now)
  return hit ? [...hit.value] : null
}

/** Keep a complete, fresh answer for `userId`. */
export function keepAccessibleProjects(userId: string, ids: readonly string[], now?: number): void {
  cache.set(userId, [...ids], now)
}

/** Forget one user's kept answer, or every user's when no id is given. */
export function forgetAccessibleProjects(userId?: string): void {
  if (userId) cache.delete(userId)
  else cache.clear()
}
