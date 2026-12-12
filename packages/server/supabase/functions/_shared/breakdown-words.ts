/**
 * FILE: packages/server/supabase/functions/_shared/breakdown-words.ts
 * PURPOSE: The `breakdown` object an agent gets beside a report's stored codes, with the console's
 *          first-read rule (review r7 S4, 2026-12-11, lead, on the owner's delegation; console:
 *          apps/admin/src/lib/experienceView.ts breakdownWords):
 *            - a first read (Stage 1's quick sort, not checked yet) below the agreement gate
 *              (first-read-agreement.json) is described by its family only, and `breakdown`
 *              says it is a first read;
 *            - a finding one of Mushi Mushi's own checks wrote says it is a prediction
 *              ("Would show as: …"), first read or not;
 *            - anything else is a checked breakdown, unchanged.
 *          `eb_primary` / `eb_secondary` are never changed (lead: rewriting them would change an
 *          existing field's meaning for every client); the `breakdown` object carries the rule.
 *
 *          Computed once, in the api's report routes (GET /v1/admin/reports and
 *          /v1/admin/reports/:id), so the hosted MCP and the published stdio package
 *          (@mushi-mushi/mcp) pass the same object through report-shapes.ts.
 *
 *          Loaded by `api`, which is near the 5 MB upload cap: it imports only files api already
 *          loads (experience-breakdown.ts, assessment.ts) plus the 2.5 KB agreement record.
 *
 * Pure: no Deno, database or zod imports.
 */

import agreement from './first-read-agreement.json' with { type: 'json' }
import { EB_FAMILY, EB_FAMILY_LABEL, EB_LABEL, isEbCode } from './experience-breakdown.ts'
import { fromCheck, type AssessableReport } from './assessment.ts'

type Row = Record<string, unknown>

/** The committed agreement record's shape (first-read-agreement.json). */
export interface FirstReadAgreementRecord {
  bar: number
  minN: number
  gatePath: string
  measurements: Array<{ path: string; measuredOn: string; n: number; familiesKappa: number | null }>
}

/**
 * May a first read be named in full (lead, on the owner's delegation, review r7 S4)? Only the
 * newest measurement on the gate path (stored first reads) counts, and only with at least minN
 * person-written reports and a family κ at or above the bar; anything less is not measured.
 * The console's copy is apps/admin/src/lib/firstReadAgreement.ts speciesWordsAllowed;
 * breakdown-words.test.ts checks the two decide alike.
 */
export function firstReadSpeciesShown(r: FirstReadAgreementRecord): boolean {
  const onPath = r.measurements.filter((m) => m.path === r.gatePath).sort((a, b) => b.measuredOn.localeCompare(a.measuredOn))
  const m = onPath[0]
  if (!m || !Number.isInteger(m.n) || m.n < r.minN) return false
  return typeof m.familiesKappa === 'number' && Number.isFinite(m.familiesKappa) && m.familiesKappa >= r.bar
}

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

/** The `breakdown` object an agent gets beside the stored codes. */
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
 * The `breakdown` object for a report row, or null when it has none (no code, or `none`). The row
 * needs eb_primary, experience, reporter_kind, source, custom_metadata (its `source` is enough)
 * and environment (its `platform` is enough). `speciesShown` defaults to the committed record's
 * gate; tests pass it.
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
