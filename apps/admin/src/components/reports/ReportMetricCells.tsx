/**
 * Heatmap / meter cells for the triage table — numeric values rendered as
 * scannable color scales instead of plain text (NN/g #6 Recognition).
 */

import { SeverityPill, Tooltip } from '../ui'
import { SEVERITY_TRAFFIC } from '../../lib/severityTraffic'
import { BADGE_DOT_LABEL } from '../../lib/chipTone'
import {
  blastRadiusBlockTone,
  blastRadiusFilledBlocks,
  blastRadiusIntensity,
  recencyBarTone,
  recencyFreshness,
  recencyHours,
} from './reportMetricViz'
import { gradedHappenedEvidence } from '../../lib/assessment'
import type { ReportRow } from './types'
import type { BugState } from '../../lib/bugState'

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

interface SeverityCellProps {
  severity: string | null | undefined
  /** A finding read in code that nobody checked: its severity in words, never red (ADR 0143). */
  muted?: boolean
}

/** Severity as a SeverityPill: glyph + word in the severity tone (Crit red =
 *  the Fix button, High amber = Triage). It replaced a 4-segment strip plus a
 *  tinted "Crit" word that read as highlighted text (2026-11-27). */
export function TableSeverityCell({ severity, muted = false }: SeverityCellProps) {
  if (!severity) {
    return <span className="text-2xs text-fg-muted">—</span>
  }
  const traffic = SEVERITY_TRAFFIC[severity as keyof typeof SEVERITY_TRAFFIC]
  if (muted) {
    return (
      <span className="text-2xs text-fg-muted" title="Not checked yet, so not shown in colour" data-testid="severity-unchecked">
        {traffic?.label ?? severity}
      </span>
    )
  }
  return (
    <Tooltip portal content={`Severity: ${traffic?.label ?? severity}`}>
      <span className="inline-flex min-w-0 max-w-full">
        <SeverityPill severity={severity} short />
      </span>
    </Tooltip>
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

/** Recency row with external label (keeps formatRelative in ReportRowView). */
export function RecencyHeatLabel({
  createdAt,
  label,
  className = '',
  wrapperClass = '',
  /** Table action column — text-only age to avoid overlapping the CTA row. */
  compact = false,
}: {
  createdAt: string
  label: string
  className?: string
  wrapperClass?: string
  compact?: boolean
}) {
  const hours = recencyHours(createdAt)
  const freshness = recencyFreshness(hours)
  const tone = recencyBarTone(hours)
  const full = new Date(createdAt).toLocaleString()

  if (compact) {
    return (
      <Tooltip portal content={full} className={wrapperClass || undefined}>
        <span className={`block w-full truncate text-right text-3xs text-fg-faint tabular-nums leading-none cursor-help ${className}`}>
          {label}
        </span>
      </Tooltip>
    )
  }

  return (
    <Tooltip portal content={full} className={wrapperClass || undefined}>
      <div className={`flex min-w-0 w-full flex-col items-stretch gap-0.5 ${className}`}>
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-fg-faint/15 border border-edge-subtle/60"
          role="progressbar"
          aria-valuenow={Math.round(freshness * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Report age: ${label}`}
        >
          <div
            className={`h-full rounded-full motion-safe:transition-[width] ${tone}`}
            style={{ width: `${Math.round(freshness * 100)}%` }}
          />
        </div>
        <span className="self-end text-2xs text-fg-faint tabular-nums cursor-help whitespace-nowrap">
          {label}
        </span>
      </div>
    </Tooltip>
  )
}
