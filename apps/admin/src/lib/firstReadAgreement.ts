/**
 * FILE: apps/admin/src/lib/firstReadAgreement.ts
 * PURPOSE: Whether the console may name a first read's breakdown in full (review r7 S4,
 *          2026-12-11, lead, on the owner's delegation). A first read (Stage 1's quick sort, not
 *          checked yet) used the same words as a checked breakdown, so "Stuck, no way forward"
 *          read as settled. Until first reads agree with the consensus often enough, they show
 *          only their family (Time, Reality, Failure, Words, Body and habit, Others).
 *
 *          The gate reads the committed record (firstReadAgreement.json, a copy of
 *          packages/server/supabase/functions/_shared/first-read-agreement.json; first-read-r7.test.ts
 *          keeps them identical), never a flag. Lead's rule: only the newest measurement on the
 *          record's gate path counts (the codes the console shows, as stored, never a replay),
 *          and it opens the words only with at least `minN` person-written reports AND a family
 *          κ at or above `bar`. Fewer reports, or no family κ, is "not measured": family only.
 *          Check findings never use this gate (experienceView.ts breakdownWords).
 */

import record from './firstReadAgreement.json'

interface AgreementMeasurement {
  path: string
  measuredOn: string
  n: number
  familiesKappa: number | null
}

interface AgreementRecord {
  bar: number
  minN: number
  gatePath: string
  measurements: AgreementMeasurement[]
}

/**
 * The newest measurement on the record's gate path, or null when there is none.
 * @internal Exported for tests.
 */
export function gateMeasurement(r: AgreementRecord): AgreementMeasurement | null {
  const onPath = r.measurements.filter((m) => m.path === r.gatePath)
  if (!onPath.length) return null
  return [...onPath].sort((a, b) => b.measuredOn.localeCompare(a.measuredOn))[0]!
}

/**
 * True when first reads may use the full breakdown words: the newest gate-path measurement has at
 * least minN reports and a family κ at or above the bar. Anything less is not measured, never a pass.
 * @internal Exported for tests.
 */
export function speciesWordsAllowed(r: AgreementRecord): boolean {
  const m = gateMeasurement(r)
  if (!m || !Number.isInteger(m.n) || m.n < r.minN) return false
  return typeof m.familiesKappa === 'number' && Number.isFinite(m.familiesKappa) && m.familiesKappa >= r.bar
}

/** For the committed record: may a first read show its full breakdown words? */
export const FIRST_READ_SPECIES_SHOWN: boolean = speciesWordsAllowed(record as AgreementRecord)
