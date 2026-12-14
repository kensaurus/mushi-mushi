/**
 * FILE: apps/admin/src/lib/derivedLabels.ts
 * PURPOSE: The old Category and Severity as labels derived from the breakdown (North Star R2, the
 *          owner's spec 2026-12-14). The live walk found "Confusing UX" beside a breakdown that said
 *          something else, side by side, with nothing saying which one to believe. The breakdown
 *          (ADR 0131) is the one source; Category and Severity stay for the API and the filters.
 *
 *          Category: the breakdown's usual categories, from the table "Mapping to category" in
 *          docs/experience/breakdowns.md (CATEGORY_USUAL_CODES below is that table). The stored
 *          category conflicts when it is not one of them. Only a checked breakdown wins a conflict:
 *          a first read or a check's prediction is not sure enough to strike a label (breakdownWords).
 *          `other` as a category takes any code, so it never conflicts.
 *          Severity: nothing maps a breakdown to a severity, so it is never struck. Fix first uses it
 *          only to break ties (ADR 0139), and the page says so.
 *          Pure, so the wording per case is tested.
 */

import { categoryLabel, severityLabel } from './tokens'
import { isEbCode, type EbCode } from './experienceBreakdown'
import { breakdownWords, type BreakdownReport } from './experienceView'

/** docs/experience/breakdowns.md "Mapping to category": the usual codes of each category. */
const CATEGORY_USUAL_CODES: Readonly<Record<string, readonly EbCode[]>> = {
  bug: ['reg', 'dup', 'dead', 'ack', 'con'],
  slow: ['wait', 'ack'],
  visual: ['body', 'exp'],
  confusing: ['lang', 'exp', 'void', 'hab', 'mis'],
  other: ['other', 'none'],
}

/** Categories whose usual codes include this code, in the table's order. */
function categoriesFor(code: EbCode): string[] {
  return Object.keys(CATEGORY_USUAL_CODES).filter((c) => CATEGORY_USUAL_CODES[c].includes(code))
}

export interface DerivedCategory {
  /** The stored category's words ("Confusing UX"), or null when none is stored. */
  stored: string | null
  /** The breakdown's usual categories in words ("Bug or Slow"). */
  derived: string
  /** The breakdown is checked and the stored category is not one of its usual ones: the breakdown wins. */
  conflict: boolean
  /** The breakdown is a first read or a prediction: it cannot overrule a label yet. */
  unchecked: boolean
}

export interface DerivedLabelsReport extends BreakdownReport {
  category?: string | null
  severity?: string | null
}

/** The category line, or null when the report has no breakdown a person can read. */
export function derivedCategory(report: DerivedLabelsReport): DerivedCategory | null {
  const words = breakdownWords(report)
  const code = report.eb_primary
  if (!words || !isEbCode(code)) return null
  const usual = categoriesFor(code)
  const derived = usual.map((c) => categoryLabel(c)).join(' or ')
  const stored = report.category ? report.category : null
  const unchecked = words.mark !== 'checked'
  const conflict = !unchecked && stored !== null && stored !== 'other' && !usual.includes(stored)
  return { stored: stored === null ? null : categoryLabel(stored), derived, conflict, unchecked }
}

/** The severity line's words: the stored value and what it is for now. */
export function severityNote(report: Pick<DerivedLabelsReport, 'severity'>): { label: string; note: string } {
  return { label: severityLabel(report.severity ?? null), note: 'breaks ties only' }
}
