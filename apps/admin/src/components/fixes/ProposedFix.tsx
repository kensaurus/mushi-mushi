/**
 * FILE: apps/admin/src/components/fixes/ProposedFix.tsx
 * PURPOSE: "Proposed fix" (ADR 0075 §4): up to three plain sentences built
 *          from what the attempt stores (lib/proposedFix.ts), a long summary
 *          cut at a sentence with "Show more", and the agent's raw
 *          explanation and error behind "Show agent log".
 *          Used on the bug page; the Fixes rows take the same component
 *          `bare` (ADR 0081): no box of its own, opened from the row's
 *          "Proposed fix" toggle, so a row is never a card inside a card.
 */

import { useState } from 'react'
import { proposedFixText, type ProposedFixSource } from '../../lib/proposedFix'
import { ContainedBlock } from '../report-detail/ReportSurface'

type Attempt = (ProposedFixSource & { error?: string | null }) | null | undefined

interface Props {
  attempt: Attempt
  className?: string
  /** No box and no label: the caller's row names it (the Fixes queue, ADR 0081). */
  bare?: boolean
}

function agentLog(attempt: Attempt): string[] {
  return [attempt?.rationale?.trim(), attempt?.error?.trim()].filter((t): t is string => Boolean(t))
}

/** What a row's toggle can open: the proposed fix, only the agent log, or nothing. */
export function proposedFixContent(attempt: Attempt): 'fix' | 'log' | null {
  if (proposedFixText(attempt).sentences.length > 0) return 'fix'
  return agentLog(attempt).length > 0 ? 'log' : null
}

export function ProposedFix({ attempt, className = '', bare = false }: Props) {
  // Plain text, cut at a sentence, never mid-word or with raw `**` (live walk 2026-12-01); the rest behind "Show more".
  const { sentences: short, more } = proposedFixText(attempt)
  const [open, setOpen] = useState(false)
  const sentences = open && more ? more : short
  const log = agentLog(attempt)
  if (sentences.length === 0 && log.length === 0) return null

  const body = (
    <div data-testid="proposed-fix" className={bare ? className : undefined}>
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
        // Bare with no sentences: the row's "Agent log" toggle already asked for the log.
        <details className="group/log mt-1.5" open={bare && sentences.length === 0 ? true : undefined} data-testid="proposed-fix-log">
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
  )
  if (bare) return body
  return (
    <ContainedBlock label="Proposed fix" tone="neutral" className={className}>
      {body}
    </ContainedBlock>
  )
}
