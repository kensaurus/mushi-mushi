/**
 * FILE: apps/admin/src/lib/firstReadAgreement.ts
 * PURPOSE: Whether the console may name a first read's breakdown in full (review r7 S4,
 *          2026-12-11, lead, on the owner's delegation). A first read (Stage 1's quick sort, not
 *          checked yet) used the same words as a checked breakdown, so "Stuck, no way forward"
 *          read as settled. Until first reads agree with the consensus often enough, they show
 *          only their family (Time, Reality, Failure, Words, Body and habit, Others).
 *
 *          The number is read from the committed record (firstReadAgreement.json, a copy of
 *          packages/server/supabase/functions/_shared/first-read-agreement.json; the server test
 *          first-read-agreement.test.ts keeps them identical), never a flag: a new measurement
 *          that reaches the bar opens the words with no code change.
 */

import record from './firstReadAgreement.json'

interface AgreementMeasurement {
  path: string
  measuredOn: string
  n: number
  familiesKappa: number
}

interface AgreementRecord {
  bar: number
  gatePath: string
  measurements: AgreementMeasurement[]
}

/**
 * The newest measurement on the record's gate path, or null when there is none.
 * @internal Exported for tests.
 */
export function gateMeasurement(r: AgreementRecord): AgreementMeasurement | null {
  const onPath = r.measurements.filter((m) => m.path === r.gatePath && Number.isFinite(m.familiesKappa))
  if (!onPath.length) return null
  return [...onPath].sort((a, b) => b.measuredOn.localeCompare(a.measuredOn))[0]!
}

/**
 * True when first reads may use the full breakdown words: the measured family agreement on the
 * gate path is at or above the bar. No measurement: not shown (a missing number is never a pass).
 * @internal Exported for tests.
 */
export function speciesWordsAllowed(r: AgreementRecord): boolean {
  const m = gateMeasurement(r)
  return m !== null && m.familiesKappa >= r.bar
}

/** For the committed record: may a first read show its full breakdown words? */
export const FIRST_READ_SPECIES_SHOWN: boolean = speciesWordsAllowed(record as AgreementRecord)
