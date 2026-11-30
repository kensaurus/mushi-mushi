/**
 * FILE: apps/admin/src/components/fixes/ProposedFix.tsx
 * PURPOSE: "Proposed fix" (ADR 0075 §4): up to three plain sentences built
 *          from what the attempt stores (lib/proposedFix.ts), with the
 *          agent's raw explanation and error behind "Show agent log".
 *          Used on the bug page; the Fixes rows take the same component.
 */

import { proposedFixSentences, type ProposedFixSource } from '../../lib/proposedFix'
import { ContainedBlock } from '../report-detail/ReportSurface'

interface Props {
  attempt: (ProposedFixSource & { error?: string | null }) | null | undefined
  className?: string
}

export function ProposedFix({ attempt, className = '' }: Props) {
  const sentences = proposedFixSentences(attempt)
  const log = [attempt?.rationale?.trim(), attempt?.error?.trim()].filter((t): t is string => Boolean(t))
  if (sentences.length === 0 && log.length === 0) return null

  return (
    <ContainedBlock label="Proposed fix" tone="neutral" className={className}>
      <div data-testid="proposed-fix">
        {sentences.length > 0 ? (
          <p className="text-xs leading-relaxed text-fg-secondary text-pretty" data-testid="proposed-fix-sentences">
            {sentences.join(' ')}
          </p>
        ) : null}
        {log.length > 0 ? (
          <details className="group/log mt-1.5" data-testid="proposed-fix-log">
            <summary className="cursor-pointer list-none text-2xs font-medium text-fg-secondary hover:text-fg">
              <span className="inline-block transition-transform group-open/log:rotate-90" aria-hidden="true">▸</span> Show agent log
            </summary>
            {log.map((text, i) => (
              <pre
                key={i}
                className="mt-1.5 max-h-60 overflow-auto rounded-sm border border-edge-subtle bg-surface-overlay p-2 font-mono text-3xs whitespace-pre-wrap text-fg-secondary wrap-anywhere"
              >
                {text}
              </pre>
            ))}
          </details>
        ) : null}
      </div>
    </ContainedBlock>
  )
}
