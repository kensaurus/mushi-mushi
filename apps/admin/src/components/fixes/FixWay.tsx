/**
 * FILE: apps/admin/src/components/fixes/FixWay.tsx
 * PURPOSE: How far a fix in the queue is, drawn small for its row: the bug's way (signal/BugWay). The state
 *          stands in words beside it, so a screen reader hears only the step.
 */

import { wayOfFix } from '../../lib/fixQueue'
import { BugWayMark, wayInWords } from '../signal/BugWay'

export function FixWayMark({ row }: { row: Parameters<typeof wayOfFix>[0] }) {
  const way = wayOfFix(row)
  return way ? <BugWayMark {...way} label={wayInWords(way.step)} /> : null
}
