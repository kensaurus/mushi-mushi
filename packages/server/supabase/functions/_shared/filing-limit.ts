/**
 * FILE: packages/server/supabase/functions/_shared/filing-limit.ts
 * PURPOSE: An audit files no more than its app can fix, and a detector whose findings are often left
 *          alone is believed less (ADR 0145, Proposed). Pure; the reads are filing-limit-db.ts.
 *
 *          Why: on 2026-12-16 audits filed 317 findings and 3 fixes merged. A list that only grows is
 *          one nobody reads.
 */

import { isChecked, levelOf, type EvidenceCheck, type EvidenceLevel } from './report-provenance.ts'

export const FILING_WINDOW_DAYS = 7
export const AUDIT_FILE_RATE_SCOPE = 'audit_report_file'

/** What an app's audits may file a day: what the app verifiably closed a day in the last week, at least one. */
export function allowedPerDay(closedInWindow: number): number {
  return Math.max(1, Math.floor(closedInWindow / FILING_WINDOW_DAYS))
}

export interface FilingClaim {
  /** An AI agent's own account files it, or it names the audit run that found it. */
  byAudit: boolean
  knownBy: string | null | undefined
  riskKind: string | null | undefined
  evidenceLevel: string | null | undefined
}

/**
 * Does this filing use one of the day's places? Not when a person ran into it, and not for a checked
 * security hole or data loss: those are filed however many there are.
 */
export function countsToLimit(f: FilingClaim): boolean {
  if (!f.byAudit || f.knownBy === 'lived') return false
  return !(f.riskKind && isChecked(f.evidenceLevel))
}

// ── A detector's record ──────────────────────────────────────────────────────

/** Over this share of settled findings left alone, its next ones are filed as suspected (Tricorder, ICSE 2015: about 10%). */
export const NOT_ACTED_ON_MAX = 0.1
/** Under this many settled findings there is no record to judge by. */
export const DETECTOR_MIN_SETTLED = 10
export const DETECTOR_WINDOW_DAYS = 90
/** Open this long with nothing done about it: left alone. */
export const LEFT_ALONE_DAYS = 30

/** Closed for a reason that says nothing about the finding. */
const NO_VERDICT: ReadonlySet<string> = new Set(['duplicate', 'moved_to_other_app'])
const ACTED: ReadonlySet<string> = new Set(['fixed', 'verified', 'resolved', 'completed'])

export interface DetectorRow {
  detector: string
  status: string
  closed_reason: string | null
  created_at: string
}

export interface DetectorRecord {
  detector: string
  filed: number
  /** Dismissed (not as a duplicate, not as an accepted risk), or open for over 30 days. */
  notActedOn: number
  /** Not acted on, of the settled ones; null when there are too few to say. */
  rate: number | null
  few: boolean
  /** An audit whose next findings are filed as suspected, whatever checked them. */
  suspectedOnly: boolean
}

export function detectorRecords(rows: readonly DetectorRow[], now: Date): DetectorRecord[] {
  const by = new Map<string, { filed: number; acted: number; left: number }>()
  for (const r of rows) {
    const d = by.get(r.detector) ?? { filed: 0, acted: 0, left: 0 }
    by.set(r.detector, d)
    d.filed++
    if (ACTED.has(r.status) || r.closed_reason === 'accepted_risk') d.acted++
    else if (r.status === 'dismissed') {
      if (!NO_VERDICT.has(r.closed_reason ?? '')) d.left++
    } else if (r.status !== 'fixing' && now.getTime() - Date.parse(r.created_at) > LEFT_ALONE_DAYS * 86_400_000) d.left++
  }
  return [...by]
    .map(([detector, d]) => {
      const settled = d.acted + d.left
      const few = settled < DETECTOR_MIN_SETTLED
      const rate = few ? null : d.left / settled
      return { detector, filed: d.filed, notActedOn: d.left, rate, few, suspectedOnly: detector.startsWith('audit:') && rate !== null && rate > NOT_ACTED_ON_MAX }
    })
    .sort((a, b) => b.filed - a.filed || a.detector.localeCompare(b.detector))
}

/**
 * What a finding is filed with: an unreliable audit's second-model reading does not count, so it is
 * suspected unless someone made it happen. A fixed rule's check and a reproduction stay.
 */
export function filedEvidence(checks: readonly EvidenceCheck[] | undefined, suspectedOnly: boolean): { evidence_checks: EvidenceCheck[]; evidence_level: EvidenceLevel } | null {
  if (!checks) return null
  const kept = suspectedOnly ? checks.filter((c) => c !== 'second_model') : [...checks]
  return { evidence_checks: kept, evidence_level: levelOf(kept) }
}
