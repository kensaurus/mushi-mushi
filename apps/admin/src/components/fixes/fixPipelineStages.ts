/**
 * FILE: apps/admin/src/components/fixes/fixPipelineStages.ts
 * PURPOSE: The fix row's left stripe tone.
 */

import type { FixAttempt } from './types'
import { isFixMerged } from '../../lib/mergeFix'

/** Left stripe tone for at-a-glance row scan (Linear / GitHub PR list pattern). */
export function fixStatusStripeClass(fix: FixAttempt): string {
  if (isFixMerged(fix)) return 'bg-ok'
  // An earlier attempt on a report a later PR fixed is history, not a failure.
  if (fix.report_fix_state === 'resolved') return 'bg-edge-subtle'
  const status = fix.status?.toLowerCase()
  if (status === 'failed') return 'bg-danger'
  if (status === 'queued' || status === 'running') return 'bg-info motion-safe:animate-pulse'
  const ci = fix.check_run_conclusion?.toLowerCase()
  if (ci === 'success') return 'bg-ok'
  if (ci === 'failure' || ci === 'timed_out') return 'bg-warn'
  if (fix.pr_url && status === 'completed') return 'bg-brand'
  return 'bg-edge-subtle'
}
