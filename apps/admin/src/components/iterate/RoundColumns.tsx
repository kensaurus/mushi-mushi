/**
 * FILE: apps/admin/src/components/iterate/RoundColumns.tsx
 * PURPOSE: One column per round of a run, on a scale from 0 to 100%, with the target as a line across them. A
 *          round without a score keeps its place and stays empty; a press reads that round.
 */

import type { PdcaIteration } from './types'

export function RoundColumns({ rounds, planned, target, current, onPick }: { rounds: readonly PdcaIteration[]; planned: number; target: number; current: string | null; onPick: (round: PdcaIteration) => void }) {
  if (rounds.length === 0) return null
  const goal = Math.round(target * 100)
  const words = (r: PdcaIteration) => `Round ${r.iteration_n}: ${r.score == null ? 'not scored' : `${Math.round(r.score * 100)}%`}`
  const left = Math.max(0, planned - rounds.length)
  return (
    <figure className="min-w-0" data-testid="round-columns">
      <figcaption className="mb-2 flex flex-wrap items-baseline gap-x-4 text-sm text-fg-secondary">
        <span className="font-semibold text-fg">Score by round</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-4 border-t-2 border-dashed border-fg" />target {goal}%</span>
      </figcaption>
      <div className="relative">
        <ol className="flex h-28 items-end gap-1.5 border-b border-edge">
          {rounds.map((r) => (
            <li key={r.id} className="h-full max-w-16 min-w-0 flex-1">
              <button type="button" aria-label={words(r)} aria-pressed={current === r.id} title={words(r)} onClick={() => onPick(r)} className={`flex size-full flex-col justify-end rounded-t-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${current === r.id ? 'bg-surface-overlay' : 'hover:bg-surface-overlay/60'}`}>
                {r.score == null ? null : <span aria-hidden="true" className={`w-full rounded-t-xs ${r.score >= target ? 'bg-ok' : 'bg-fg-secondary'}`} style={{ height: `${Math.max(1, Math.round(r.score * 100))}%` }} data-testid="round-fill" />}
              </button>
            </li>
          ))}
          {Array.from({ length: Math.min(left, 20) }, (_, i) => <li key={`left-${i}`} aria-hidden="true" className="h-full max-w-16 min-w-0 flex-1" />)}
        </ol>
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-fg" style={{ bottom: `${goal}%` }} />
      </div>
      <ol aria-hidden="true" className="mt-1 flex gap-1.5 text-center text-xs tabular-nums text-fg-secondary">
        {rounds.map((r) => <li key={r.id} className={`max-w-16 min-w-0 flex-1 ${current === r.id ? 'font-semibold text-fg' : ''}`}>{r.score == null ? '—' : `${Math.round(r.score * 100)}%`}</li>)}
        {Array.from({ length: Math.min(left, 20) }, (_, i) => <li key={`left-${i}`} className="max-w-16 min-w-0 flex-1" />)}
      </ol>
    </figure>
  )
}
