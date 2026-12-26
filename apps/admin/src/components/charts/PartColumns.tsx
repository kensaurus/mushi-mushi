/**
 * FILE: apps/admin/src/components/charts/PartColumns.tsx
 * PURPOSE: One column per week (or day) with the part that counts filled: how many first readings were
 *          graded, and in how many the grader agreed. Height is the amount, the fill is the share, so a good
 *          week with three grades does not look like a good week with three hundred. Weeks come from
 *          lib/weekColumns.ts, which keeps the empty ones. DayColumns is for counts of the last days.
 */

export interface PartColumn {
  id: string
  /** Under the column: "Dec 21". */
  label: string
  whole: number
  part: number
}

const clamp = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0)

export function PartColumns({ columns, label, partWord, wholeWord, className = '' }: {
  columns: readonly PartColumn[]
  /** What the picture is: "Agreement by week". */
  label: string
  /** "agreed" and "graded", for the legend and the names of the columns. */
  partWord: string
  wholeWord: string
  className?: string
}) {
  const max = Math.max(0, ...columns.map((c) => clamp(c.whole)))
  if (max === 0) return null
  const words = (c: PartColumn) => `${c.label}: ${Math.min(clamp(c.part), clamp(c.whole))} ${partWord} of ${clamp(c.whole)} ${wholeWord}`
  return (
    <figure className={`min-w-0 ${className}`} data-testid="part-columns">
      <figcaption className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-secondary">
        <span className="font-semibold text-fg">{label}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="size-2.5 rounded-micro bg-fg" />{partWord}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="size-2.5 rounded-micro border border-fg-secondary" />{wholeWord}, not {partWord}</span>
      </figcaption>
      <ol className="flex h-32 min-w-0 items-end gap-1.5 border-b border-edge">
        {columns.map((c) => {
          const whole = clamp(c.whole)
          const part = Math.min(clamp(c.part), whole)
          return (
            <li key={c.id} title={words(c)} className="flex h-full min-w-0 max-w-16 flex-1 flex-col justify-end">
              <span className="sr-only">{words(c)}</span>
              {/* "21/25": a narrow column breaks it after the stroke. */}
              {whole > 0 ? <span aria-hidden="true" className="mb-1 text-center text-xs leading-tight tabular-nums text-fg-secondary"><span className="font-semibold text-fg">{part}</span>/<wbr />{whole}</span> : null}
              <span aria-hidden="true" className={`flex min-h-px flex-col justify-end overflow-hidden rounded-t-xs ${whole > 0 ? 'border border-b-0 border-fg-secondary' : ''}`} style={{ height: `${(whole / max) * 75}%` }} data-testid="part-column">
                <span className="bg-fg" style={{ height: `${whole > 0 ? (part / whole) * 100 : 0}%` }} data-testid="part-column-fill" />
              </span>
            </li>
          )
        })}
      </ol>
      <ol aria-hidden="true" className="mt-1 flex min-w-0 gap-1.5 text-xs text-fg-secondary">
        {/* The first and last day stand under their own column's outer edge: centred, the last one left the page on a phone. */}
        {columns.map((c, i) => (
          <li key={c.id} className={`flex min-w-0 max-w-16 flex-1 whitespace-nowrap ${columns.length <= 6 ? 'justify-center' : i === 0 ? 'justify-start' : 'justify-end'}`}>
            {i === 0 || i === columns.length - 1 || columns.length <= 6 ? c.label : null}
          </li>
        ))}
      </ol>
    </figure>
  )
}
