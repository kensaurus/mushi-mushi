/**
 * FILE: packages/server/supabase/functions/mcp/breakdown-words.ts
 * PURPOSE: The hosted MCP's report breakdown, with the console's first-read rule (review r7 S4,
 *          2026-12-11, lead, on the owner's delegation; console: apps/admin/src/lib/experienceView.ts
 *          breakdownWords):
 *            - a first read (Stage 1's quick sort, not checked yet) below the agreement gate
 *              (_shared/first-read-agreement.json) reports only its family: `eb_primary` becomes
 *              the family letter (a value the `breakdown` filter accepts), `eb_secondary` null,
 *              and `breakdown` says it is a first read;
 *            - a finding one of Mushi Mushi's own checks wrote says it is a prediction
 *              ("Would show as: …"), first read or not;
 *            - anything else is a checked breakdown, unchanged.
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

/** What an agent is told about each kind of breakdown. */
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
 * The row with its breakdown in the words the console uses. `speciesShown` defaults to the
 * committed record's gate; tests pass it. A row with no breakdown (or `none`) is returned as it is.
 */
export function withBreakdownWords(row: Row, speciesShown: boolean = SPECIES_SHOWN): Row {
  const code = row.eb_primary
  if (!isEbCode(code) || code === 'none') return row
  const firstRead = isFirstRead(row)
  const kind = row.reporter_kind
  const predicted = kind !== 'end_user' && kind !== 'operator' && fromCheck(row as AssessableReport)
  const familyOnly = firstRead && !predicted && !speciesShown
  const family = EB_FAMILY[code]
  if (familyOnly) {
    return {
      ...row,
      eb_primary: family,
      eb_secondary: null,
      breakdown: { kind: 'first_read', words: EB_FAMILY_LABEL[family], family_only: true, note: BREAKDOWN_NOTE.first_read },
    }
  }
  const words = EB_LABEL[code]
  return {
    ...row,
    breakdown: predicted
      ? { kind: 'predicted', words: `Would show as: ${words}`, family_only: false, first_read: firstRead, note: BREAKDOWN_NOTE.predicted }
      : { kind: firstRead ? 'first_read' : 'checked', words, family_only: false, note: firstRead ? BREAKDOWN_NOTE.first_read_full : BREAKDOWN_NOTE.checked },
  }
}

/**
 * A documented projection with the breakdown words; the source row supplies what the projection
 * drops (experience, source, reporter_kind), so a list row is judged like a detail row.
 */
export function shapedBreakdown(projected: Row, source: Row | null | undefined, includeRaw: boolean, speciesShown?: boolean): Row {
  if (includeRaw || !source) return projected
  // A list row carries custom_metadata.source as metadata_source: a check finding can be named there.
  const meta = source.custom_metadata ?? (typeof source.metadata_source === 'string' ? { source: source.metadata_source } : null)
  const judged = withBreakdownWords({ ...source, custom_metadata: meta, ...projected }, speciesShown)
  if (!('breakdown' in judged)) return projected
  return {
    ...projected,
    eb_primary: judged.eb_primary,
    ...('eb_secondary' in projected || judged.eb_secondary === null ? { eb_secondary: judged.eb_secondary } : {}),
    breakdown: judged.breakdown,
  }
}
