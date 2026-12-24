// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi

/** Report statuses from before the classification. Every later one (classified, fixing, fixed, dismissed …) had it. */
const NOT_CLASSIFIED = new Set(['new', 'pending', 'submitted', 'queued'])

/**
 * The share of reports that are classified, from the counts per status in GET /v1/admin/stats.
 * 1 for a project without reports. Null when the answer holds no counts: the check then has nothing
 * to judge and must not pass.
 */
export function classifiedShare(stats: unknown): number | null {
  const byStatus = (stats as { byStatus?: unknown } | null | undefined)?.byStatus
  if (typeof byStatus !== 'object' || byStatus === null || Array.isArray(byStatus)) return null
  let total = 0
  let waiting = 0
  for (const [status, count] of Object.entries(byStatus)) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null
    total += count
    if (NOT_CLASSIFIED.has(status)) waiting += count
  }
  return total === 0 ? 1 : (total - waiting) / total
}

/** The min-coverage input as a number from 0 to 1, or null for anything else. */
export function parseMinCoverage(raw: string): number | null {
  const value = Number(raw.trim() || '0.8')
  return value >= 0 && value <= 1 ? value : null
}
