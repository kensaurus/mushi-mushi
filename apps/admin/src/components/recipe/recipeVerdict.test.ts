import { describe, expect, it } from 'vitest'
import { problemPhrase, rankProblems, recipeVerdict, type VerdictDetector } from './recipeVerdict'
import { checkFixPrompt } from '../portfolio/RadarPanel'
import { holesSplit, holesSplitWords } from './dependencyHoles'
import { blueprintFindings } from '../../lib/checkCardStatus'

const det = (over: Partial<VerdictDetector>): VerdictDetector => ({ ruleId: 'x', title: 'A check passes', state: 'ok', findings: [], ...over })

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
    expect(v.metrics.map((m) => [m.label, m.value])).toEqual([
      ['Risk checks not met', 2],
      ['Shipped packages with holes', 15],
    ])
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
    const none = recipeVerdict({ detectors: [det({ state: 'unknown' })], holes: 0, behind: [] })
    expect(none.tone).toBe('neutral')
    expect(none.next).toEqual({ kind: 'run' })
    expect(recipeVerdict({ detectors: null, holes: 0, behind: [] }).tone).toBe('neutral')
    const ok = recipeVerdict({ detectors: [det({ state: 'ok' })], holes: 0, behind: [] })
    expect(ok.tone).toBe('ok')
    expect(ok.next).toBeNull()
    expect(ok.metrics).toEqual([])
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
    expect(problemPhrase(det({ title: 'Store names match.', state: 'finding' }), 0)).toBe('not met: Store names match')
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

describe('recipeVerdict holes visual', () => {
  it('draws the visual under the holes number only', () => {
    const v = recipeVerdict({ detectors: [det({ ruleId: 'known_vulnerable_dependency', state: 'finding', findings: [{ severity: 'error' }] })], holes: 3, behind: [], holesVisual: 'bar' })
    expect(v.metrics.find((m) => m.label === 'Shipped packages with holes')?.visual).toBe('bar')
    expect(v.metrics.find((m) => m.label === 'Risk check not met')?.visual).toBeUndefined()
  })
})

describe('review r8 #7: the holes tile agrees with the risk check and Health', () => {
  it('says the tile counts shipped packages and how many more are development-only', () => {
    // The walk: tile "Dependency with holes 1" beside the risk check's "4 upgrades to make" and Health's "4 packages".
    const v = recipeVerdict({ detectors: [det({ ruleId: 'known_vulnerable_dependency', state: 'finding', findings: [{ severity: 'error' }] })], holes: 1, devOnlyHoles: 3, behind: [] })
    const tile = v.metrics.find((m) => m.label === 'Shipped package with holes')!
    expect(tile.value).toBe(1)
    expect(tile.hint).toBe('Packages with known holes that ship to your users. 3 more are development-only; the risk check below lists all 4.')
  })

  it("names Checks' App blueprint number beside the setup items (77 findings vs 4 parts)", () => {
    const behind = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }, { key: 'd', label: 'D' }]
    const elements = [{ state: 'drift', findingsCount: 70 }, { state: 'error', findingsCount: 7 }, { state: 'ok', findingsCount: 5 }, { state: 'unknown', findingsCount: 2 }]
    expect(blueprintFindings(elements)).toBe(77)
    const v = recipeVerdict({ detectors: [], holes: 0, behind, blueprintFindings: blueprintFindings(elements) })
    // Review r9 #7: the total is in the visible label, not only behind the (i).
    const tile = v.metrics.find((m) => m.label === 'Setup items to check, 77 findings in all')!
    expect(tile.value).toBe(4)
    expect(tile.hint).toBe('Parts of the blueprint to look at. Together the parts have 77 findings, the number Checks shows for App blueprint.')
    // No findings: the plain label.
    expect(recipeVerdict({ detectors: [], holes: 0, behind, blueprintFindings: 0 }).metrics[0]!.label).toBe('Setup items to check')
  })

  it('one split for every page', () => {
    const rows = [{ dev: false }, { dev: true }, { dev: true }, { dev: true }]
    expect(holesSplit(rows)).toEqual({ all: 4, shipped: 1, devOnly: 3 })
    expect(holesSplitWords(holesSplit(rows))).toBe('1 ships to your users, 3 are development-only')
    expect(holesSplitWords(holesSplit([{ dev: false }]))).toBe('')
  })
})
