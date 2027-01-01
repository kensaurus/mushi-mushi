import { describe, expect, it } from 'vitest'
import { findingsInAll, problemPhrase, rankProblems, recipeVerdict, riskSplit, type VerdictDetector } from './recipeVerdict'
import { checkFixPrompt } from './riskChecks'
import { holesSplit, holesSplitWords } from './dependencyHoles'
import { blueprintFindings } from '../../lib/checkCardStatus'

const det = (over: Partial<VerdictDetector>): VerdictDetector => ({ ruleId: 'x', title: 'A check passes', state: 'ok', findings: [], ...over })

describe('riskSplit', () => {
  it('says how the list adds up when suspected checks stand in it, and nothing when they do not', () => {
    const real = det({ state: 'finding', findings: [{ severity: 'warn' }] })
    const suspected = det({ state: 'finding', findings: [{ severity: 'warn', evidence: 'suspected' }] })
    expect(riskSplit([real, real, real, suspected])).toBe('3 need you, 1 suspected')
    expect(riskSplit([real, suspected])).toBe('1 needs you, 1 suspected')
    expect(riskSplit([real])).toBe('')
    expect(riskSplit([suspected])).toBe('')
  })
})

describe('recipeVerdict', () => {
  it('leads with the worst risk check and offers the fix-all prompt for dependency holes', () => {
    const v = recipeVerdict({
      detectors: [
        det({ ruleId: 'privacy_link', title: 'Privacy link works', state: 'finding', findings: [{ severity: 'warn', fix: 'Fix the link.' }] }),
        det({ ruleId: 'known_vulnerable_dependency', title: 'No known holes in your dependencies', state: 'finding', findings: [{ severity: 'error', fix: 'Upgrade next to 16.5.0.' }] }),
        det({ ruleId: 'domain', title: 'Domain renews', state: 'error' }),
        det({ ruleId: 'ok1', state: 'ok' }),
      ],
      holes: 15,
      behind: [],
    })
    expect(v.tone).toBe('danger')
    expect(v.sentence).toBe('3 risk checks need you. Start here: 15 dependencies have known security holes (and 2 more below).')
    expect(v.next).toEqual({ kind: 'fix-holes' })
  })

  it('offers the check prompt when the worst check has fixes, and a re-run when every problem could not finish', () => {
    expect(recipeVerdict({ detectors: [det({ ruleId: 'p', state: 'finding', findings: [{ severity: 'warn', fix: 'do it' }] })], holes: 0, behind: [] }).next).toEqual({ kind: 'fix-check', ruleId: 'p' })
    const rerun = recipeVerdict({ detectors: [det({ ruleId: 'd', title: 'Domain renews', state: 'error' })], holes: 0, behind: [] })
    expect(rerun.next).toEqual({ kind: 'rerun' })
    expect(rerun.tone).toBe('warn')
    expect(rerun.sentence).toContain('Domain renews could not be checked')
  })

  it('names the blueprint cards when no check found anything, and is never green without a result', () => {
    const behind = recipeVerdict({ detectors: [det({ state: 'ok' })], holes: 0, behind: [{ key: 'ci', label: 'CI builds' }] })
    expect(behind.sentence).toBe('No risk check found a problem, but CI builds needs a look.')
    expect(behind.next).toEqual({ kind: 'element', key: 'ci', label: 'CI builds' })
    expect(behind.tone).toBe('warn')
    // Only never checked: said, without a warning (2026-12-30).
    const unchecked = recipeVerdict({ detectors: [det({ state: 'ok' })], holes: 0, behind: [{ key: 'db', label: 'Database schema', unchecked: true }, { key: 'map', label: 'Pages and user flows', unchecked: true }] })
    expect(unchecked).toEqual({ tone: 'neutral', sentence: 'No risk check found a problem. Not checked yet: Database schema, Pages and user flows.', next: { kind: 'element', key: 'db', label: 'Database schema' } })
    // Eight names made the sentence three lines: three, and how many more.
    const many = ['A', 'B', 'C', 'D', 'E'].map((label) => ({ key: label, label }))
    expect(recipeVerdict({ detectors: null, holes: 0, behind: many }).sentence).toBe('No risk check has a result yet, and A, B, C and 2 more parts need a look.')
    const none = recipeVerdict({ detectors: [det({ state: 'unknown' })], holes: 0, behind: [] })
    expect(none.tone).toBe('neutral')
    expect(none.next).toEqual({ kind: 'run' })
    expect(recipeVerdict({ detectors: null, holes: 0, behind: [] }).tone).toBe('neutral')
    const ok = recipeVerdict({ detectors: [det({ state: 'ok' })], holes: 0, behind: [] })
    expect(ok.tone).toBe('ok')
    expect(ok.next).toBeNull()
  })
})

describe('rankProblems / problemPhrase', () => {
  it('puts serious findings first and checks that could not finish last', () => {
    const order = rankProblems([
      det({ ruleId: 'e', state: 'error' }),
      det({ ruleId: 'w', state: 'finding', findings: [{ severity: 'warn' }] }),
      det({ ruleId: 's', state: 'finding', findings: [{ severity: 'high' }] }),
    ]).map((d) => d.ruleId)
    expect(order).toEqual(['s', 'w', 'e'])
    expect(problemPhrase(det({ title: 'Store names match.', state: 'finding' }), 0)).toBe('"Store names match" is not met')
    expect(problemPhrase(det({ ruleId: 'known_vulnerable_dependency', state: 'finding' }), 1)).toBe('1 dependency has known security holes')
  })
})

describe('checkFixPrompt', () => {
  it('lists each finding with its place and fix', () => {
    const text = checkFixPrompt({
      title: 'Privacy link works',
      reason: '1 broken link.',
      findings: [{ id: 'f', severity: 'warn', message: 'The privacy link 404s', filePath: 'app/layout.tsx', line: 12, fix: 'Point it at /privacy.', target: null }],
    })
    expect(text).toContain('"Privacy link works" is not met: 1 broken link.')
    expect(text).toContain('- The privacy link 404s (app/layout.tsx:12)\n  Fix: Point it at /privacy.')
  })
})

describe('review r8 #7: the blueprint\'s numbers agree with Checks and Health', () => {
  it("says Checks' What it is built from number beside the parts (77 findings vs 4 parts)", () => {
    const elements = [{ state: 'drift', findingsCount: 70 }, { state: 'error', findingsCount: 7 }, { state: 'ok', findingsCount: 5 }, { state: 'unknown', findingsCount: 2 }]
    expect(blueprintFindings(elements)).toBe(77)
    // Review r9 #7: the total is visible text, not only behind an (i).
    expect(findingsInAll(blueprintFindings(elements))).toBe('77 findings in all')
    expect(findingsInAll(1)).toBe('1 finding in all')
    expect(findingsInAll(0)).toBe('')
  })

  it('one split for every page', () => {
    const rows = [{ dev: false }, { dev: true }, { dev: true }, { dev: true }]
    expect(holesSplit(rows)).toEqual({ all: 4, shipped: 1, devOnly: 3 })
    expect(holesSplitWords(holesSplit(rows))).toBe('1 ships to your users, 3 are development-only')
    expect(holesSplitWords(holesSplit([{ dev: false }]))).toBe('')
  })
})
