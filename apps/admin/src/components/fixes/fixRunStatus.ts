/**
 * FILE: apps/admin/src/components/fixes/fixRunStatus.ts
 * PURPOSE: Fix, dispatch and CI states as the console's one status system
 *          (StatusMark, 2026-11-18): running pulses blue, passed is a green
 *          ✓, failed a red ✕, waiting an amber clock, skipped grey ○,
 *          cancelled struck grey. Shared by the Fixes rows, the in-flight
 *          dispatches and the Pipeline page.
 */

import type { RunStatus } from '../signal/StatusMark'

const FIX_STATUS: Record<string, RunStatus> = {
  pending: 'waiting',
  queued: 'waiting',
  dispatched: 'waiting',
  running: 'running',
  exporting: 'running',
  training: 'running',
  validating: 'running',
  exported: 'passed',
  trained: 'passed',
  validated: 'passed',
  promoted: 'passed',
  completed: 'passed',
  merged: 'passed',
  failed: 'failed',
  error: 'failed',
  dead_letter: 'failed',
  rejected: 'failed',
  cancelled: 'cancelled',
  // A dispatch that finished without opening a PR did not deliver the fix.
  completed_no_pr: 'slow',
}

/** A fix attempt's or a dispatch job's status as a mark. */
export function fixRunStatus(status: string | null | undefined): RunStatus {
  if (!status) return 'idle'
  if (status.startsWith('skipped')) return 'idle'
  return FIX_STATUS[status] ?? 'idle'
}


