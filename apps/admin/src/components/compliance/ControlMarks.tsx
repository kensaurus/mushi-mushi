/**
 * FILE: apps/admin/src/components/compliance/ControlMarks.tsx
 * PURPOSE: One mark for each control the last check looked at, worst first, with the counts in words.
 *          It says what was checked and nothing more: a passed check is no certificate.
 */

import { pluralizeWithCount } from '../../lib/format'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'

type Result = 'pass' | 'warn' | 'fail'

const LOOK: Record<Result, { tone: SignalTone; words: string }> = {
  fail: { tone: 'danger', words: 'failed' },
  warn: { tone: 'warn', words: 'to look at' },
  pass: { tone: 'ok', words: 'passed' },
}

export function ControlMarks({ controls }: { controls: ReadonlyArray<{ id: string; status: Result; name: string }> }) {
  if (controls.length === 0) return null
  const groups = (['fail', 'warn', 'pass'] as const)
    .map((result) => ({ result, items: controls.filter((c) => c.status === result) }))
    .filter((g) => g.items.length > 0)
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-fg-secondary" data-testid="control-marks">
      {groups.map(({ result, items }) => (
        <span key={result} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex flex-wrap gap-1.5" aria-hidden="true">
            {items.map((c) => <span key={c.id} title={c.name} data-control={result} className="inline-flex"><StatusGlyph tone={LOOK[result].tone} /></span>)}
          </span>
          <span className="tabular-nums">{items.length} {LOOK[result].words}</span>
        </span>
      ))}
      <span className="sr-only">{pluralizeWithCount(controls.length, 'control')} checked.</span>
    </div>
  )
}
