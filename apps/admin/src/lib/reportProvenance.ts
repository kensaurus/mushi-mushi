/**
 * FILE: apps/admin/src/lib/reportProvenance.ts
 * PURPOSE: How a report is known and how sure it is (ADR 0143, Proposed; owner's review r5,
 *          2026-12-17), apart from who filed it (reporterLabel.ts). The server stores `known_by`
 *          (lived, observed, inferred) and, for a finding nobody ran into, `evidence_level`
 *          (suspected, verified, reproduced; nobody can set "verified" by hand).
 *
 *          "Felt" only for what someone lived. A finding worked out from code reads "Read in code,
 *          by an audit", with its level, and only a checked one (verified or reproduced) may be red.
 *          An older server sends none of this: nothing changes then.
 */

export interface ProvenanceFields {
  known_by?: string | null
  evidence_level?: string | null
  risk_kind?: string | null
  detector?: string | null
}

export const READ_IN_CODE = 'Read in code, by an audit'

const LEVEL_WORD: Readonly<Record<string, string>> = { suspected: 'Suspected', verified: 'Verified', reproduced: 'Reproduced' }
const LEVEL_HINT: Readonly<Record<string, string>> = {
  suspected: 'Not checked yet: it may be fine.',
  verified: 'A second model family checked the finding and agreed.',
  reproduced: 'Someone made it happen and wrote down the steps.',
}

/** A finding nobody ran into and nothing measured: an audit worked it out from code or settings. */
export function isReadInCode(r: ProvenanceFields): boolean {
  return r.known_by === 'inferred'
}

/** Checked: verified or reproduced. Anything else, or nothing, is not. */
export function isCheckedLevel(level: string | null | undefined): boolean {
  return level === 'verified' || level === 'reproduced'
}

/** May its severity be drawn in red? Not for a finding read in code that nobody checked. */
export function mayBeRed(r: ProvenanceFields): boolean {
  return !isReadInCode(r) || isCheckedLevel(r.evidence_level)
}

/** The tag beside a finding read in code ("Read in code · Suspected"), or null for anything else. */
export function provenanceTag(r: ProvenanceFields): { word: string; hint: string; checked: boolean } | null {
  if (!isReadInCode(r)) return null
  const level = r.evidence_level ?? ''
  const word = LEVEL_WORD[level] ?? 'Not yet rated'
  const hint = `${READ_IN_CODE}${r.detector ? ` (${r.detector})` : ''}: nobody ran into it. ${LEVEL_HINT[level] ?? 'Mushi Mushi has not rated how sure it is yet.'}`
  return { word: `Read in code · ${word}`, hint, checked: isCheckedLevel(level) }
}
