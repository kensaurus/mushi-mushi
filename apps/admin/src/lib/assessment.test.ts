/**
 * The console's evidence words (ADR 0133). The sign rules themselves are checked against the
 * server in packages/server/src/__tests__/assessment.test.ts; this covers what only the console
 * does: recount from the row, keep a stored reproduction, read a list row's stored grade, and the
 * sentence with a calibrated probability word.
 */
import { describe, expect, it } from 'vitest'
import { evidenceSentence, gradedHappenedEvidence, happenedEvidence, reportEvidence } from './assessment'

describe('reportEvidence', () => {
  it('recounts the signs from the row, so evidence joined later (backend spans) counts', () => {
    const r = { source: 'widget', description: 'it went back', experience: { grade: { level: 'E1', signs: ['symbol'] } } }
    expect(reportEvidence(r).level).toBe('E1')
    expect(reportEvidence({ ...r, backend_spans: [{ span_json: { status: 'error' } }] })).toMatchObject({ level: 'E2', signs: ['symbol', 'index'], provisional: true })
  })

  it("counts the evidence that it happened the same way after a first read (P1-C): the first read's doubt is about how it broke", () => {
    const r = { source: 'widget', description: 'it went back', sentry_event_id: 'e', experience: { source: 'stage1', grade: { level: 'E1', signs: ['symbol', 'index'] } } }
    expect(reportEvidence(r)).toMatchObject({ level: 'E2', label: 'Two kinds of evidence agree', provisional: true })
    expect(reportEvidence({ ...r, experience: { ...r.experience, source: 'stage2' } }).level).toBe('E2')
  })

  it('keeps a stored reproduction or live confirmation, and a stored contradiction', () => {
    expect(reportEvidence({ experience: { grade: { level: 'E4', signs: [] } } })).toMatchObject({ level: 'E4', label: 'Confirmed live', provisional: false })
    const c = reportEvidence({ source: 'widget', description: 'x', sentry_event_id: 'e', experience: { grade: { level: 'E2', signs: [], contradiction: 'screen said saved' } } })
    expect(c).toMatchObject({ level: 'E1', contradiction: 'screen said saved' })
  })

  it('has no probability word until p is calibrated; a model\'s own number never becomes one', () => {
    expect(reportEvidence({ source: 'widget', description: 'x', experience: { p_raw: 0.97, confidence: 0.97 } }).qualifier).toBeNull()
    expect(evidenceSentence(reportEvidence({ source: 'widget', description: 'x', experience: { p: 0.85 } }))).toBe('Likely, one sign')
  })
})

describe('gradedHappenedEvidence (a list row)', () => {
  // A row the server graded reads its evidence; a row written before ADR 0133 reads nothing, never a guess.
  it('reads a graded row, or nothing for a row written before ADR 0133', () => {
    expect(gradedHappenedEvidence({ source: 'widget', description: 'x', experience: { grade: { level: 'E0', signs: ['smell'] } } })).toMatchObject({ label: 'One sign' })
    expect(gradedHappenedEvidence({ source: 'widget', description: 'x', experience: { confidence: 0.95 } })).toBeNull()
    expect(gradedHappenedEvidence({ source: 'widget', description: 'x', experience: null })).toBeNull()
  })
})

// N4 (2026-12-09): one recount for the "What happened" line, a Bugs row's hover and the graph.
describe('happenedEvidence', () => {
  const firstRead = { source: 'stage1', grade: { level: 'E1', signs: ['symbol'] } }

  it("adds the row's own signs to the stored grade: a first read's grade left out the picture", () => {
    expect(happenedEvidence({ source: 'widget', description: 'x', screenshot_path: 's.png', experience: firstRead })).toMatchObject({
      level: 'E2', label: 'Two kinds of evidence agree', signs: ['symbol', 'icon'],
    })
  })

  it('keeps the stored signs a list row cannot see (no logs on a row)', () => {
    expect(happenedEvidence({ source: 'widget', description: 'x', experience: { grade: { level: 'E2', signs: ['symbol', 'index'] } } })).toMatchObject({ level: 'E2', signs: ['symbol', 'index'] })
  })

  it('keeps a stored reproduction; a stored live confirmation is about the fix, so the signs decide', () => {
    expect(happenedEvidence({ source: 'widget', description: 'x', experience: { grade: { level: 'E3', signs: ['symbol'] } } }).label).toBe('Reproduced')
    expect(happenedEvidence({ source: 'widget', description: 'x', experience: { grade: { level: 'E4', signs: ['symbol'] } } }).label).toBe('One sign')
  })

  it('a stored contradiction still lowers it one step', () => {
    expect(happenedEvidence({ source: 'widget', description: 'x', screenshot_path: 's', experience: { grade: { level: 'E1', signs: [], contradiction: 'screen said saved' } } })).toMatchObject({ level: 'E1', contradiction: 'screen said saved' })
  })

  it('gradedHappenedEvidence: nothing for a report the server never graded', () => {
    expect(gradedHappenedEvidence({ source: 'widget', description: 'x', experience: null })).toBeNull()
    expect(gradedHappenedEvidence({ source: 'widget', description: 'x', screenshot_path: 's', experience: firstRead })!.level).toBe('E2')
  })
})
