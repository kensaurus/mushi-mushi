/**
 * FILE: apps/admin/src/components/fixes/ProposedFix.tsx
 * PURPOSE: "Proposed fix" (ADR 0075 §4): up to three plain sentences built
 *          from what the attempt stores (lib/proposedFix.ts), a long summary
 *          cut at a sentence with "Show more", and the agent's raw
 *          explanation and error behind "Show agent log".
 *          Used on the bug page; the Fixes rows take the same component.
 */

import { useState } from 'react'
import { proposedFixText, type ProposedFixSource } from '../../lib/proposedFix'
import { ContainedBlock } from '../report-detail/ReportSurface'

interface Props {
  attempt: (ProposedFixSource & { error?: string | null }) | null | undefined
  className?: string
}

export function ProposedFix({ attempt, className = '' }: Props) {
  // Plain text, cut at a sentence, never mid-word or with raw `**` (live walk 2026-12-01); the rest behind "Show more".
  const { sentences: short, more } = proposedFixText(attempt)
  const [open, setOpen] = useState(false)
  const sentences = open && more ? more : short
  const log = [attempt?.rationale?.trim(), attempt?.error?.trim()].filter((t): t is string => Boolean(t))
  if (sentences.length === 0 && log.length === 0) return null

  return (
    <ContainedBlock label="Proposed fix" tone="neutral" className={className}>
      <div data-testid="proposed-fix">
        {sentences.length > 0 ? (
          <p className="max-w-reading text-sm leading-relaxed text-fg-secondary text-pretty wrap-anywhere" data-testid="proposed-fix-sentences">
            {sentences.join(' ')}
            {more ? (
              <>
                {' '}
                <button
                  type="button"
                  // At least 40 px tall: a phone tap target (live walk 2026-12-01, N4).
                  // The padding gives a 40 px target without growing the line it sits on.
                  className="-my-2.5 inline-block whitespace-nowrap py-2.5 font-medium text-link hover:underline"
                  aria-expanded={open}
                  onClick={() => setOpen((v) => !v)}
                  data-testid="proposed-fix-more"
                >
                  {open ? 'Show less' : 'Show more'}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {log.length > 0 ? (
          <details className="group/log mt-1.5" data-testid="proposed-fix-log">
            <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-xs font-medium text-fg-secondary hover:text-fg max-sm:min-h-10">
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
