/**
 * FILE: apps/admin/src/components/fixes/RollbackResultView.tsx
 * PURPOSE: The result screen of "Revert this fix" and "Roll back this
 *          release" (ADR 0102): one headline, then every step as glyph + word
 *          + what happened, with the link it made. A failed or skipped step
 *          says why, so a person sees what ran, what did not, and what to do.
 */

import { Badge } from '../ui'
import type { RollbackResult, RollbackStep } from '../../lib/qualityGate'
import type { StatusSeverity } from '../../lib/chipTone'

const STEP_META: Record<RollbackStep['status'], { glyph: string; word: string; tone: StatusSeverity }> = {
  done: { glyph: '✓', word: 'Done', tone: 'ok' },
  failed: { glyph: '✕', word: 'Failed', tone: 'danger' },
  skipped: { glyph: '–', word: 'Skipped', tone: 'neutral' },
}

interface Props {
  result: RollbackResult
  testId?: string
}

export function RollbackResultView({ result, testId = 'rollback-result' }: Props) {
  return (
    <div role="status" aria-live="polite" data-testid={testId} className="space-y-1 border-l-2 border-rule pl-2 text-2xs">
      <p className={`font-medium ${result.ok ? 'text-fg' : 'text-danger'}`} data-testid={`${testId}-headline`}>
        {result.headline}
      </p>
      <ol className="space-y-0.5">
        {result.steps.map((s, i) => {
          const meta = STEP_META[s.status]
          return (
            <li key={`${s.label}-${i}`} className="leading-snug" data-testid={`${testId}-step`} data-status={s.status}>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={meta.tone} icon={meta.glyph} className="shrink-0">
                  {meta.word}
                </Badge>
                <span className="text-fg-secondary">{s.label}</span>
                {s.url && (
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-accent-foreground underline underline-offset-2">
                    Open ↗
                  </a>
                )}
              </div>
              <p className="mt-0.5 text-fg-muted">{s.detail}</p>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
