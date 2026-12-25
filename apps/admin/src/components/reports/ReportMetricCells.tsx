/**
 * The marks a Bugs row and its panel share: the severity (shape and word), how many people it reached,
 * and "Check the evidence".
 */

import { SeverityPill, Tooltip } from '../ui'
import { BADGE_DOT_LABEL, severityTone } from '../../lib/chipTone'
import { mayBeRed } from '../../lib/reportProvenance'
import { reportSourceKind, showsSeverity } from '../../lib/reportSourceKind'
import { ReportSourceTag } from './ReportSourceTag'
import {
  blastRadiusBlockTone,
  blastRadiusFilledBlocks,
  blastRadiusIntensity,
} from './reportMetricViz'
import { gradedHappenedEvidence } from '../../lib/assessment'
import type { ReportRow } from './types'
import type { BugState } from '../../lib/bugState'
import { Sign } from '../signal/Sign'

interface LookFirstChipProps {
  /** The row's one status (server bug-state.ts): the chip shows when it leads with "look first". */
  bugState: BugState | null | undefined
  /**
   * The row, for its evidence words (ADR 0133): the same recount of signs as the bug page's
   * "What happened" line (assessment.ts happenedEvidence), so it never says One sign beside a
   * picture the page counts. Nothing when the server has not graded the report.
   */
  row?: ReportRow
  className?: string
}

/**
 * "Check the evidence": shown when the server says this bug leads with "look first" and why
 * (`bug_state.fix_offer_reason`, ADR 0134): no model read it, Stage 2 called it ambiguous, or
 * fixes for its kind of report have rarely shipped. Until 2026-12-08 it showed under a model
 * confidence of 0.8, a number that did not rank which fixes shipped. It says what to do and,
 * when the row has it, how much evidence there is ("Guess", "One sign"), never a percentage or a
 * meter (ADR 0133). Amber is the warning colour, never red; no tinted box (ADR 0077).
 */
export function LookFirstChip({ bugState, row, className = '' }: LookFirstChipProps) {
  const reason = bugState && !bugState.fix_offered ? bugState.fix_offer_reason : null
  if (!reason) return null
  // A list row carries custom_metadata->>source as metadata_source; the sign rules read it there.
  const evidence = row ? gradedHappenedEvidence({ ...row, custom_metadata: row.metadata_source ? { source: row.metadata_source } : null }) : null
  return (
    <Tooltip portal content={`${reason}${evidence ? ` Evidence: ${evidence.label}.` : ''}`}>
      <span
        className={`${BADGE_DOT_LABEL} shrink-0 whitespace-nowrap cursor-help ${className}`}
        data-testid="look-first-chip"
      >
        <span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full bg-warn-edge" />
        Check the evidence{evidence ? ` · ${evidence.label}` : ''}
      </span>
    </Tooltip>
  )
}

/**
 * The row's severity, drawn once: its shape and its word. A finding read in code that nobody checked
 * keeps the shape in grey, never its colour (ADR 0143), and a question mark after the word. A setup task or a test is not a bug, so it
 * says what it is instead.
 */
export function RowSeverity({ row }: { row: ReportRow }) {
  if (!showsSeverity(reportSourceKind(row))) return <ReportSourceTag report={row} className="border-0! px-0!" />
  if (!row.severity) return <span className="text-sm text-fg-muted" title="Not scored yet">—</span>
  if (mayBeRed(row)) return <SeverityPill severity={row.severity} />
  const s = severityTone(row.severity)
  return (
    <span className="relative inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-fg-muted" title="Not checked yet, so not shown in colour" data-testid="severity-unchecked">
      <Sign char={s.glyph} />
      {s.label}
      <span aria-hidden="true" className="-ml-1.5">?</span>
      <span className="sr-only">, not checked yet</span>
    </span>
  )
}

interface BlastRadiusMeterProps {
  value: number
  /** Tooltip body (caller supplies dedup vs unique-user copy). */
  tooltip: string
}

const BLAST_BLOCKS = 5

/** Block heatmap for blast radius (×N felt). */
export function BlastRadiusMeter({ value, tooltip }: BlastRadiusMeterProps) {
  if (value <= 1) return null

  const intensity = blastRadiusIntensity(value)
  const filled = blastRadiusFilledBlocks(value, BLAST_BLOCKS)

  return (
    <Tooltip portal content={tooltip}>
      <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-edge-subtle bg-surface-overlay/30 px-1.5 py-0.5 cursor-help">
        <span className="inline-flex gap-px shrink-0" aria-hidden="true">
          {Array.from({ length: BLAST_BLOCKS }, (_, i) => (
            <span
              key={i}
              className={`h-2 w-1 rounded-hairline ${blastRadiusBlockTone(intensity, i < filled)}`}
            />
          ))}
        </span>
        <span className="text-2xs tabular-nums text-fg-secondary whitespace-nowrap">
          ×{value}
        </span>
      </span>
    </Tooltip>
  )
}
