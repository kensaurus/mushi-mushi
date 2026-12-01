/**
 * FILE: apps/admin/src/lib/needsYouSeen.ts
 * PURPOSE: "+3 since you last looked" under Home's Needs you (live walk
 *          2026-12-01, U1). The count moved 36 → 35 → 23 in 15 minutes while
 *          the owner walked the console: 18 bugs were dismissed in that hour,
 *          a real change, but nothing on the page said so.
 *
 *          The last count this browser saw is kept per person and app in
 *          localStorage (two people on one browser each get their own).
 *          Storage can throw (private windows, blocked site data), so every
 *          read and write is guarded and an unknown last count says nothing.
 */

const KEY_PREFIX = 'mushi:needs-you-seen:'

function seenKey(projectId: string, userId?: string | null): string {
  return `${KEY_PREFIX}${userId ? `${userId}:` : ''}${projectId}`
}

/** The count this browser last saw for the app, or null when unknown. */
export function readNeedsYouSeen(projectId: string, userId?: string | null): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(seenKey(projectId, userId))
    if (raw == null) return null
    const n = Number(raw)
    return Number.isInteger(n) && n >= 0 ? n : null
  } catch {
    return null
  }
}

export function writeNeedsYouSeen(projectId: string, count: number, userId?: string | null): void {
  try {
    globalThis.localStorage?.setItem(seenKey(projectId, userId), String(count))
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

/**
 * "+1 since you opened this page": the count moved while the page stayed open
 * (re-check 2026-12-01 night, U1: Needs you went 13 → 14 → 15 in twenty
 * minutes with no note). Null until it moves.
 */
export function sinceOpenedLine(first: number | null, current: number | null): string | null {
  if (first == null || current == null || first === current) return null
  const d = current - first
  return d > 0 ? `+${d} since you opened this page` : `${-d} fewer since you opened this page`
}
