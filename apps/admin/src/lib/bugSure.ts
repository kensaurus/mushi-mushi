/**
 * FILE: apps/admin/src/lib/bugSure.ts
 * PURPOSE: How sure it is that a bug happens, as steps to draw and a word to read (ADR 0133, 0143, 0169). A bug
 *          that happened has four, counted from its signs: one sign, two kinds agree, reproduced, confirmed
 *          live; a guess has reached none of them. A finding read in the code has its own three. The list's row does not carry the signs, so there only a stored
 *          grade counts, and null means nothing is drawn: an empty ladder would read as "surely not". With the whole
 *          report the signs are counted, graded or not.
 */

import { EVIDENCE_LEVELS, evidenceSentence, gradedHappenedEvidence, reportEvidence } from './assessment'
import { howSure, type ProvenanceFields } from './reportProvenance'

export interface BugSure {
  /** How many steps are filled; 0 for a guess and for a finding nobody rated. */
  step: number
  of: 3 | 4
  word: string
  hint: string | null
  /** Two kinds of sign that do not agree, in words. */
  contradiction: string | null
}

/** The list's row carries `custom_metadata.source` as `metadata_source`; the sign rules read it there. */
export function sureOf(bug: Parameters<typeof reportEvidence>[0] & ProvenanceFields & { metadata_source?: string | null }, whole = false): BugSure | null {
  const read = howSure(bug)
  if (read) return { step: read.step, of: 3, word: read.words, hint: read.hint, contradiction: null }
  const graded = whole
    ? reportEvidence(bug)
    : gradedHappenedEvidence(bug.custom_metadata || !bug.metadata_source ? bug : { ...bug, custom_metadata: { source: bug.metadata_source } })
  if (!graded) return null
  return { step: EVIDENCE_LEVELS.indexOf(graded.level), of: 4, word: evidenceSentence(graded), hint: null, contradiction: graded.contradiction }
}
