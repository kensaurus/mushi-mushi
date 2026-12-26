const DAY_MS = 86_400_000

/** When a signal leaves the list: "Leaves in 3 days", "Leaves tomorrow", "Leaves today". */
export function leavesIn(expiresAt: string | null | undefined, now = Date.now()): string | null {
  const t = Date.parse(expiresAt ?? '')
  if (!Number.isFinite(t)) return null
  const days = Math.ceil((t - now) / DAY_MS)
  if (days <= 0) return 'Leaves today'
  return days === 1 ? 'Leaves tomorrow' : `Leaves in ${days} days`
}
