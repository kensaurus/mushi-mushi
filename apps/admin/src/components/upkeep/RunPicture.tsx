/**
 * FILE: apps/admin/src/components/upkeep/RunPicture.tsx
 * PURPOSE: The jobs of an upkeep run as a row of marks, oldest first (ADR 0161): what the run holds stands on the
 *          line, what did not get in stands below it. Solid is checked by the server and a machine, a ring only by a
 *          machine. The marks on the line are the changes the sentence beside it counts. Its words: runMarks (lib/upkeep).
 */

import { runMarks, type RunMark, type UpkeepRun } from '../../lib/upkeep'

const STEP = 16
const ON = 7
const BELOW = 21
const H = 28

function Mark({ is, x }: { is: RunMark; x: number }) {
  switch (is) {
    case 'both':
      return <circle cx={x} cy={ON} r={5} fill="currentColor" className="text-fg-secondary" data-mark={is} />
    case 'machine':
      return <circle cx={x} cy={ON} r={4} strokeWidth={2} stroke="currentColor" className="fill-surface-root text-fg-secondary" data-mark={is} />
    case 'open':
      return <rect x={x - 4} y={ON - 4} width={8} height={8} strokeWidth={2} stroke="currentColor" className="fill-surface-root text-info" data-mark={is} />
    case 'refused':
      return <path d={`M${x - 3.5} ${BELOW - 3.5}l7 7m0-7l-7 7`} strokeWidth={2} stroke="currentColor" className="text-warn" data-mark={is} />
    case 'none':
      return <path d={`M${x - 3.5} ${BELOW}h7`} strokeWidth={2} stroke="currentColor" className="text-fg-faint" data-mark={is} />
  }
}

export function RunPicture({ run }: { run: Pick<UpkeepRun, 'jobs'> }) {
  const { marks, counts, says, leftOut } = runMarks(run.jobs)
  if (marks.length === 0) return null
  const x = (i: number) => i * STEP + STEP / 2
  const on = marks.flatMap((m, i) => (m.is === 'refused' || m.is === 'none' ? [] : [i]))
  return (
    <figure className="min-w-0" data-testid="upkeep-run-picture">
      <svg viewBox={`0 0 ${marks.length * STEP} ${H}`} width={marks.length * STEP} height={H} role="img" aria-label={says} className="max-w-full">
        {on.length > 1 ? <line x1={x(on[0]!)} x2={x(on.at(-1)!)} y1={ON} y2={ON} strokeWidth={2} stroke="currentColor" className="text-fg-faint" /> : null}
        {marks.map((m, i) => <g key={m.id}><title>{m.title}</title><Mark is={m.is} x={x(i)} /></g>)}
      </svg>
      <figcaption aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-fg-secondary">
        {counts.map((c) => (
          <span key={c.is} className="inline-flex items-center gap-1">
            <svg viewBox={`0 ${c.is === 'refused' || c.is === 'none' ? 14 : 0} 14 14`} className="size-3 shrink-0"><Mark is={c.is} x={7} /></svg>
            <span className="tabular-nums"><span className="font-semibold text-fg">{c.count}</span> {c.word}</span>
          </span>
        ))}
        {leftOut > 0 ? <span>The {marks.length} newest jobs are drawn.</span> : null}
      </figcaption>
    </figure>
  )
}
