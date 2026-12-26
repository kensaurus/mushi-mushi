/**
 * FILE: apps/admin/src/components/iterate/ScoreBar.tsx
 * PURPOSE: A score from 0 to 100% as a bar with its number, and the run's target as a tick on it. Green once
 *          the target is reached, neutral before: a run has no other line between good and bad. No score is
 *          said, never drawn as a zero.
 */

import { TargetMeter } from '../ui/kpi-tile'

const pct = (v: number) => Math.round(v * 100)

export function ScoreBar({ score, target, className = '' }: { score: number | null; /** 0 to 1. */ target?: number; className?: string }) {
  if (score == null) return <span className={`text-sm text-fg-secondary ${className}`}>Not scored</span>
  const reached = target != null && score >= target
  return (
    <span className={`flex items-center gap-2 ${className}`}>
      <span className="block w-24 shrink-0">
        <TargetMeter value={score} target={target} barClass={reached ? 'bg-ok' : 'bg-fg-secondary'} label={target == null ? `${pct(score)}%` : `${pct(score)}%, target ${pct(target)}%`} />
      </span>
      <span className="text-sm tabular-nums text-fg">{pct(score)}%</span>
    </span>
  )
}
