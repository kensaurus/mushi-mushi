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

import { isCodeAudit, type ReportSourceInput } from './reportSourceKind'

export interface ProvenanceFields {
  known_by?: string | null
  evidence_level?: string | null
  risk_kind?: string | null
  detector?: string | null
}

const READ_IN_CODE = 'Read in code, by an audit'

const LEVEL_WORD: Readonly<Record<string, string>> = { suspected: 'Suspected', verified: 'Verified', reproduced: 'Reproduced' }
const LEVEL_HINT: Readonly<Record<string, string>> = {
  suspected: 'Not checked yet: it may be fine.',
  verified: 'A second model family checked the finding and agreed.',
  reproduced: 'Someone made it happen and wrote down the steps.',
}

/** A finding nobody ran into and nothing measured: an audit worked it out from code or settings. */
function isReadInCode(r: ProvenanceFields): boolean {
  return r.known_by === 'inferred'
}

/** Checked: verified or reproduced. Anything else, or nothing, is not. */
function isCheckedLevel(level: string | null | undefined): boolean {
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

const KNOWN_BY: Readonly<Record<string, string>> = { lived: 'Someone ran into it', observed: 'Measured while it ran', inferred: 'Read in the code' }

/** How it is known, in the panel's words; null from an older server. */
export function knownByWords(r: ProvenanceFields): string | null {
  return (r.known_by && KNOWN_BY[r.known_by]) || null
}

const SURE: Readonly<Record<string, { step: number; words: string }>> = {
  suspected: { step: 1, words: 'Suspected, not proven yet' },
  verified: { step: 2, words: 'Checked by a second model' },
  reproduced: { step: 3, words: 'Reproduced' },
}

/**
 * How sure a finding read in code is, as a step out of three; null for anything else (its signs say). An audit's
 * report from before `known_by` was stored is known by who filed it.
 */
export function howSure(r: ProvenanceFields & ReportSourceInput): { step: number; words: string; hint: string } | null {
  const audit = !r.known_by && isCodeAudit(r)
  if (!isReadInCode(r) && !audit) return null
  const level = r.evidence_level ?? ''
  if (audit && !SURE[level]) return { step: 1, words: 'Read in the code', hint: 'An audit found it by reading the code. Nobody has seen it happen.' }
  return { ...(SURE[level] ?? { step: 0, words: 'Not rated yet' }), hint: LEVEL_HINT[level] ?? 'Mushi Mushi has not rated how sure it is yet.' }
}
