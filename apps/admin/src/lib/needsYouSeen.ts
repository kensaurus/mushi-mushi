/**
 * FILE: apps/admin/src/lib/needsYouSeen.ts
 * PURPOSE: "+3 since you last looked" under Home's Needs you (live walk
 *          2026-12-01, U1). The count moved 36 → 35 → 23 in 15 minutes while
 *          the owner walked the console: 18 bugs were dismissed in that hour,
 *          a real change, but nothing on the page said so.
 *
 *          The last count this browser saw is kept per app in localStorage.
 *          Storage can throw (private windows, blocked site data), so every
 *          read and write is guarded and an unknown last count says nothing.
 */

const KEY_PREFIX = 'mushi:needs-you-seen:'

/** The count this browser last saw for the app, or null when unknown. */
export function readNeedsYouSeen(projectId: string): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(KEY_PREFIX + projectId)
    if (raw == null) return null
    const n = Number(raw)
    return Number.isInteger(n) && n >= 0 ? n : null
  } catch {
    return null
  }
}

export function writeNeedsYouSeen(projectId: string, count: number): void {
  try {
    globalThis.localStorage?.setItem(KEY_PREFIX + projectId, String(count))
  } catch {
    // Storage blocked: the line just stays away next time.
  }
}

/** "+3 since you last looked", "2 fewer since you last looked", or null (unknown or unchanged). */
export function needsYouChangeLine(previous: number | null, current: number): string | null {
  if (previous == null || previous === current) return null
  const d = current - previous
  return d > 0 ? `+${d} since you last looked` : `${-d} fewer since you last looked`
}
