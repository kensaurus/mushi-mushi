/**
 * The marks a Bugs row and its panel share: the severity (shape and word) and
 * "Check the evidence".
 */

import { SeverityPill, Tooltip } from '../ui'
import { BADGE_DOT_LABEL } from '../../lib/chipTone'
import { severityLook } from '../../lib/severityTraffic'
import { mayBeRed } from '../../lib/reportProvenance'
import { reportSourceKind, showsSeverity } from '../../lib/reportSourceKind'
import { ReportSourceTag } from './ReportSourceTag'
import { gradedHappenedEvidence } from '../../lib/assessment'
import type { ReportRow } from './types'
import type { BugState } from '../../lib/bugState'
import { SeverityMark } from '../signal/SeverityMark'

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
 * `explain` (the panel): the question mark's sentence opens on focus and on a tap too. A row has it on hover
 * only: its tap opens the bug, and a stop per row would double the way through the list with the keyboard.
 */
export function RowSeverity({ row, explain = false }: { row: ReportRow; explain?: boolean }) {
  if (!showsSeverity(reportSourceKind(row))) return <ReportSourceTag report={row} className="border-0! px-0!" />
  if (!row.severity) return <span className="text-sm text-fg-muted" title="Not scored yet">—</span>
  if (mayBeRed(row)) return <SeverityPill severity={row.severity} />
  const word = (
    <>
      <SeverityMark severity={row.severity} flat />
      <span data-word="">{severityLook(row.severity).label}</span>
      <span data-word="" aria-hidden="true" className="-ml-1.5">?</span>
      {/* A row has no stop of its own for the sentence, so it is read with the row. */}
      <span className="sr-only">{explain ? ', not sure yet' : `. ${NOT_SURE}`}</span>
    </>
  )
  const look = 'relative inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-fg-muted cursor-help'
  return (
    <Tooltip portal content={NOT_SURE} tapToOpen={explain}>
      {explain ? (
        <button type="button" aria-description={NOT_SURE} className={`${look} tap rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60`} data-testid="severity-unchecked">{word}</button>
      ) : (
        <span className={look} data-testid="severity-unchecked">{word}</span>
      )}
    </Tooltip>
  )
}

const NOT_SURE = 'Not sure yet: Mushi Mushi read this in the code, and nobody has checked it.'
