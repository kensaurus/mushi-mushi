/**
 * FILE: apps/admin/src/lib/fixTries.ts
 * PURPOSE: The tries of an agent as marks: how one try ended, the tries of one bug in their order, and the
 *          newest try that failed and still waits for somebody.
 *
 *          Red is only a failure nobody has solved yet. A try that failed before a later one fixed the bug
 *          is history: grey, with its word. A green tick is a change that shipped, not a drafted one.
 */

import type { FixAttempt } from '../components/fixes/types'
import type { RunStatus } from '../components/signal/StatusMark'
import { fixRunStatus } from '../components/fixes/fixRunStatus'
import { isSuperseded, needsAttention } from './fixReportTruth'
import { isFixMerged } from './mergeFix'
import { shippedInPr } from './shippedIn'
import { pipelineStatusLabel } from './tokens'

export interface TryMark {
  status: RunStatus
  word: string
}

/** How one try ended. */
export function tryMark(fix: FixAttempt): TryMark {
  if (isFixMerged(fix) || shippedInPr(fix)) return { status: 'passed', word: 'Shipped' }
  const run = fixRunStatus(fix.status)
  if (run === 'failed') return isSuperseded(fix) ? { status: 'cancelled', word: 'Failed, solved later' } : { status: 'failed', word: 'Failed' }
  if (run !== 'passed') return { status: run, word: pipelineStatusLabel(fix.status) }
  if (fix.pr_state === 'closed') return { status: 'cancelled', word: 'Closed without merging' }
  return { status: 'waiting', word: fix.pr_url ? 'Waits in its pull request' : pipelineStatusLabel(fix.status) }
}

const byStart = (a: FixAttempt, b: FixAttempt) => a.started_at.localeCompare(b.started_at)

/** The tries of each bug, oldest first. Only the ones loaded: an older page can hold earlier tries. */
export function triesByReport(fixes: readonly FixAttempt[]): Map<string, FixAttempt[]> {
  const by = new Map<string, FixAttempt[]>()
  for (const f of fixes) by.set(f.report_id, [...(by.get(f.report_id) ?? []), f])
  for (const list of by.values()) list.sort(byStart)
  return by
}

/** The newest `count` tries, oldest first: time runs to the right. */
export function newestTries(fixes: readonly FixAttempt[], count: number): FixAttempt[] {
  return [...fixes].sort(byStart).slice(-count)
}

/** The newest try that failed on a bug nobody has fixed since. */
export function newestFailedTry(fixes: readonly FixAttempt[]): FixAttempt | null {
  // `reverse().find`, not `findLast`: that one is ES2023 and the console's `lib` is ES2022.
  return [...fixes].sort(byStart).reverse().find((f) => needsAttention(f) && tryMark(f).status === 'failed') ?? null
}
