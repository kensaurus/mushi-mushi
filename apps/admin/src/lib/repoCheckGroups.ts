/**
 * FILE: apps/admin/src/lib/repoCheckGroups.ts
 * PURPOSE: The Fixes queue's "one cause" grouping (ADR 0131 N3/N4, live walk 2026-12-08): rows whose
 *          fix the repo's own git hook check refused, when that check refused other bugs' fixes too
 *          (bug_state.repo_check, server repo-hook-check.ts), grouped by the checks they name. The
 *          yen-yen queue showed 7 separate "Fix failed" rows for one failing knip-all.
 */

import type { BugState } from './bugState'

export interface RepoCheckGroup {
  /** "knip-all|lint": the checks, sorted. */
  key: string
  checks: string[]
  /** Queue rows this check stopped. */
  reportIds: string[]
  /**
   * Fixes the check stopped in the last 14 days, the rows' own evidence included (the largest
   * `others` + 1, never fewer than the rows): the one number the page says for this cause.
   */
  stopped: number
  /** The earliest refusal any of them saw (ISO). */
  since: string
}

/** Groups, the biggest first. Rows without `repo_check` are left out. */
export function repoCheckGroups(rows: ReadonlyArray<{ report_id: string; bug_state: Pick<BugState, 'repo_check'> }>): RepoCheckGroup[] {
  const byKey = new Map<string, RepoCheckGroup>()
  for (const row of rows) {
    const block = row.bug_state.repo_check
    if (!block || block.checks.length === 0) continue
    const checks = [...block.checks].sort()
    const key = checks.join('|')
    const g = byKey.get(key) ?? { key, checks, reportIds: [], stopped: 0, since: block.since }
    if (!g.reportIds.includes(row.report_id)) g.reportIds.push(row.report_id)
    if (block.since && block.since < g.since) g.since = block.since
    g.stopped = Math.max(g.stopped, g.reportIds.length, block.others + 1)
    byKey.set(key, g)
  }
  return [...byKey.values()].sort((a, b) => b.stopped - a.stopped || a.key.localeCompare(b.key))
}

/**
 * A grouped row's own line: short, and no full sentence, so seven rows do not repeat the note's
 * whole explanation (the bug page keeps the server's full line).
 */
export function repoCheckRowLine(block: { checks: readonly string[] }): string {
  return `Stopped by your repo's own check: ${block.checks.join(', ')} (see above)`
}
