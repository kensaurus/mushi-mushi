/**
 * FILE: packages/server/supabase/functions/mcp/breakdown-words.ts
 * PURPOSE: The hosted MCP's report breakdown, with the console's first-read rule (review r7 S4,
 *          2026-12-11, lead, on the owner's delegation; console: apps/admin/src/lib/experienceView.ts
 *          breakdownWords):
 *            - a first read (Stage 1's quick sort, not checked yet) below the agreement gate
 *              (_shared/first-read-agreement.json) is described by its family only, and
 *              `breakdown` says it is a first read;
 *            - a finding one of Mushi Mushi's own checks wrote says it is a prediction
 *              ("Would show as: …"), first read or not;
 *            - anything else is a checked breakdown, unchanged.
 *          `eb_primary` / `eb_secondary` are never changed (lead: rewriting them would change an
 *          existing field's meaning for every client); the new `breakdown` object carries the rule.
 *          Applied to the documented projections only: includeRaw returns the stored row as it is.
 *
 *          Hosted only, on purpose: report-shapes.ts is byte-identical to the published
 *          @mushi-mushi/mcp package (check-catalog-sync.mjs), which is frozen while the npm soak
 *          runs. The stdio transport gets the same rule in report-shapes.ts after the soak.
 */

import agreement from '../_shared/first-read-agreement.json' with { type: 'json' }
import { EB_FAMILY, EB_FAMILY_LABEL, EB_LABEL, isEbCode } from '../_shared/experience-breakdown.ts'
import { fromCheck, type AssessableReport } from '../_shared/assessment.ts'
import { firstReadSpeciesShown, type FirstReadAgreementRecord } from '../_shared/first-read-rules.ts'

type Row = Record<string, unknown>

const SPECIES_SHOWN = firstReadSpeciesShown(agreement as FirstReadAgreementRecord)

/**
 * What an agent is told about each kind of breakdown.
 * @internal Exported for tests.
 */
export const BREAKDOWN_NOTE = {
  checked: 'Checked: the diagnosis, a person, the reporter or a fixed rule named it.',
  first_read: "First read, not checked yet: only the kind of break is given until first reads agree with checked ones often enough.",
  first_read_full: 'First read, not checked yet.',
  predicted: 'Predicted: one of Mushi Mushi\'s own checks found it; nobody has run into it yet.',
} as const

const isFirstRead = (row: Row): boolean => {
  const exp = row.experience
  return Boolean(exp && typeof exp === 'object' && (exp as { source?: unknown }).source === 'stage1')
}

/**
 * The `breakdown` object an agent gets beside the stored codes.
 * @internal Exported for tests.
 */
export interface BreakdownWords {
  kind: 'checked' | 'first_read' | 'predicted'
  /** What a person would read: full words, "Would show as: …", or only the family's name. */
  words: string
  family_only: boolean
  /** The family letter (T, R, F, W, B, O): also a `breakdown` filter value. */
  family: string
  /** The stored code (`eb_primary`) the words describe. */
  species_code: string
  /** Set on a prediction: whether the code is also a first read. */
  first_read?: boolean
  note: string
}

/**
 * The `breakdown` object for a row, or null when it has none (no code, or `none`). `speciesShown`
 * defaults to the committed record's gate; tests pass it.
 * @internal Exported for tests.
 */
export function breakdownWordsOf(row: Row, speciesShown: boolean = SPECIES_SHOWN): BreakdownWords | null {
  const code = row.eb_primary
  if (!isEbCode(code) || code === 'none') return null
  const firstRead = isFirstRead(row)
  const kind = row.reporter_kind
  const predicted = kind !== 'end_user' && kind !== 'operator' && fromCheck(row as AssessableReport)
  const family = EB_FAMILY[code]
  const base = { family, species_code: code }
  if (predicted) {
    return { kind: 'predicted', words: `Would show as: ${EB_LABEL[code]}`, family_only: false, ...base, first_read: firstRead, note: BREAKDOWN_NOTE.predicted }
  }
  if (firstRead && !speciesShown) {
    return { kind: 'first_read', words: EB_FAMILY_LABEL[family], family_only: true, ...base, note: BREAKDOWN_NOTE.first_read }
  }
  return firstRead
    ? { kind: 'first_read', words: EB_LABEL[code], family_only: false, ...base, note: BREAKDOWN_NOTE.first_read_full }
    : { kind: 'checked', words: EB_LABEL[code], family_only: false, ...base, note: BREAKDOWN_NOTE.checked }
}

/**
 * A documented projection with the `breakdown` object added; the source row supplies what the
 * projection drops (experience, source, reporter_kind), so a list row is judged like a detail row.
 * The stored codes are left exactly as they are. includeRaw: the projection unchanged.
 */
export function shapedBreakdown(projected: Row, source: Row | null | undefined, includeRaw: boolean, speciesShown?: boolean): Row {
  if (includeRaw || !source) return projected
  // A list row carries custom_metadata.source as metadata_source: a check finding can be named there.
  const meta = source.custom_metadata ?? (typeof source.metadata_source === 'string' ? { source: source.metadata_source } : null)
  const breakdown = breakdownWordsOf({ ...source, custom_metadata: meta, ...projected }, speciesShown)
  return breakdown ? { ...projected, breakdown } : projected
}
