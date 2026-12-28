/**
 * How a report is known (ADR 0143, owner's review r5): "Felt" only for what someone lived; a finding read
 * in code says so with its level, and only a checked one may be red.
 */
import { describe, expect, it } from 'vitest'
import { howSure, knownByWords, mayBeRed, provenanceTag } from './reportProvenance'
import { feltHeading } from './reporterLabel'

describe('report provenance', () => {
  it('a finding read in code names its level, and "Not yet rated" when there is none', () => {
    expect(provenanceTag({ known_by: 'inferred', evidence_level: 'suspected' })).toMatchObject({ word: 'Read in code · Suspected', checked: false })
    expect(provenanceTag({ known_by: 'inferred', evidence_level: 'verified' })).toMatchObject({ word: 'Read in code · Verified', checked: true })
    expect(provenanceTag({ known_by: 'inferred', evidence_level: 'reproduced' })).toMatchObject({ word: 'Read in code · Reproduced', checked: true })
    expect(provenanceTag({ known_by: 'inferred', evidence_level: null })).toMatchObject({ word: 'Read in code · Not yet rated', checked: false })
    expect(provenanceTag({ known_by: 'inferred', detector: 'audit-security' })!.hint).toContain('(audit-security)')
  })

  it('nothing for what someone lived, a monitor measured, or an older server', () => {
    for (const r of [{ known_by: 'lived' }, { known_by: 'observed' }, {}]) expect(provenanceTag(r)).toBeNull()
  })

  it('only a checked finding read in code may be red', () => {
    expect(mayBeRed({ known_by: 'inferred', evidence_level: 'suspected' })).toBe(false)
    expect(mayBeRed({ known_by: 'inferred', evidence_level: null })).toBe(false)
    expect(mayBeRed({ known_by: 'inferred', evidence_level: 'verified' })).toBe(true)
    expect(mayBeRed({ known_by: 'lived' })).toBe(true)
    expect(mayBeRed({})).toBe(true)
  })

  it('says how it is known and how sure, as steps out of three; nothing for an older server', () => {
    expect(knownByWords({ known_by: 'inferred' })).toBe('Read in the code')
    expect(knownByWords({ known_by: 'lived' })).toBe('Someone ran into it')
    expect(knownByWords({})).toBeNull()
    expect(howSure({ known_by: 'inferred', evidence_level: 'suspected' })).toMatchObject({ step: 1, words: 'Suspected, not proven yet' })
    expect(howSure({ known_by: 'inferred', evidence_level: 'reproduced' })).toMatchObject({ step: 3, words: 'Reproduced' })
    expect(howSure({ known_by: 'inferred' })).toMatchObject({ step: 0, words: 'Not rated yet' })
    expect(howSure({ known_by: 'lived', evidence_level: 'verified' })).toBeNull()
    // Audits from before known_by was stored: known by who filed them, and a stored level still wins.
    for (const old of [{ source: 'code_audit' }, { source: 'widget', metadata_source: 'audit-loop-2026-10-26' }, { source: 'widget', custom_metadata: { source: 'audit-loop-2026-10-26' } }]) {
      expect(howSure(old)).toEqual({ step: 1, words: 'Read in the code', hint: 'An audit found it by reading the code. Nobody has seen it happen.' })
      expect(howSure({ ...old, evidence_level: 'verified' })).toMatchObject({ step: 2, words: 'Checked by a second model' })
    }
    expect(howSure({ source: 'widget' })).toBeNull()
  })

  it('"Felt" only for what someone lived', () => {
    expect(feltHeading('agent', 'inferred')).toEqual({ label: 'Read in code', by: 'by an audit' })
    expect(feltHeading('operator', 'inferred')).toEqual({ label: 'Read in code', by: 'by an audit' })
    expect(feltHeading('operator', 'observed')).toEqual({ label: 'Observed', by: null })
    expect(feltHeading('agent', 'observed')).toEqual({ label: 'Observed', by: 'by an agent' })
    expect(feltHeading('operator', 'lived')).toEqual({ label: 'Felt', by: 'by your team' })
    expect(feltHeading('operator')).toEqual({ label: 'Felt', by: 'by your team' })
  })
})
