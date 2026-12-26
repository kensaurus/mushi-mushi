/**
 * FILE: apps/admin/src/lib/ciVerdict.ts
 * PURPOSE: The summary at the top of /ci: outcome counts for the window and the one-sentence verdict.
 */

import type { CiOverview } from './ciTypes'

// ── Summary (top of /ci) ────────────────────────────────────────────────────

/** Finished jobs by outcome over the window, from the server's stats. */
export interface CiOutcomeCounts {
  passed: number
  codeFailures: number
  infra: number
  /** Cancelled, skipped, or still waiting or running. */
  other: number
  total: number
}

/**
 * Outcome counts for the summary bar. `passed` is jobs that finished testing
 * and passed. Machine stops stay in `infra`: they never finished testing, so
 * they are not folded into the pass rate.
 * @internal Exported for tests.
 */
export function ciOutcomeCounts(stats: Pick<CiOverview['stats'], 'jobs' | 'passed' | 'infraFailures' | 'codeFailures'>): CiOutcomeCounts {
  const failed = stats.codeFailures + stats.infraFailures
  const passed = Math.min(Math.max(0, stats.passed), Math.max(0, stats.jobs - failed))
  return {
    passed,
    codeFailures: stats.codeFailures,
    infra: stats.infraFailures,
    other: Math.max(0, stats.jobs - passed - failed),
    total: stats.jobs,
  }
}

/**
 * The window's outcome counts, from ONE source (2026-11-18: the headline said "777 jobs failed on
 * the code in 7 days" from the whole window while the bar beside it said "Tests failed 67" from
 * the newest 1,005 jobs read). When the server counted the whole window (stats.windowJobs and
 * stats.hourly) every number comes from there; otherwise from the jobs read, flagged `sampled`.
 */
export function ciWindowCounts(stats: Pick<CiOverview['stats'], 'jobs' | 'passed' | 'infraFailures' | 'codeFailures' | 'hourly' | 'windowJobs'>): CiOutcomeCounts & { sampled: boolean } {
  const read = ciOutcomeCounts(stats)
  if (stats.windowJobs == null || !stats.hourly) return { ...read, sampled: false }
  const sum = (k: 'passed' | 'codeFailures' | 'infraFailures') => stats.hourly!.reduce((n, h) => n + h[k], 0)
  const codeFailures = sum('codeFailures')
  const infra = sum('infraFailures')
  const total = Math.max(stats.windowJobs, codeFailures + infra)
  const passed = Math.min(sum('passed'), total - codeFailures - infra)
  return { passed, codeFailures, infra, other: Math.max(0, total - passed - codeFailures - infra), total, sampled: false }
}

export interface CiVerdict {
  tone: 'ok' | 'warn' | 'danger' | 'neutral'
  headline: string
  detail: string
}

/**
 * One plain sentence for the CI page's "Last 7 days": does the week need you, and what.
 * The live queue (running, waiting) is the status board's, right above it: repeating
 * "3 jobs are waiting" here said the same thing twice (2026-11-16).
 */
export function ciVerdict(o: Pick<CiOverview, 'stats' | 'window'>): CiVerdict {
  // The same counts the bar under it draws (ciWindowCounts), so the two never disagree.
  const c = ciWindowCounts(o.stats)
  const days = `${o.window.days} day${o.window.days === 1 ? '' : 's'}`

  if (c.infra > 0 && c.infra >= c.codeFailures) {
    return {
      tone: 'warn',
      headline: 'Most failures are the test machine, not your code.',
      detail: `${c.infra} of ${c.infra + c.codeFailures} failed jobs in ${days} never finished testing. Re-run them; "Speed it up" below says why the machine stops.`,
    }
  }
  if (c.codeFailures > 0) {
    return {
      tone: 'neutral',
      headline: `${c.codeFailures} job${c.codeFailures === 1 ? '' : 's'} failed on the code in ${days}.`,
      detail: `${c.infra ? `${c.infra} more in ${days} stopped because of the test machine. ` : ''}Open a failed job's logs, or its fix to send it back.`,
    }
  }
  return {
    tone: 'ok',
    headline: c.total ? `CI is healthy: every finished job passed in ${days}.` : `No jobs in ${days}.`,
    detail: `${c.total ? `${c.total} job${c.total === 1 ? '' : 's'}.` : ''}`.trim(),
  }
}
