/**
 * FILE: packages/server/src/__tests__/ux-scorecard-stats.test.ts
 * PURPOSE: The numbers a scorecard run shows (ADR 0067 corrections,
 *          2026-11-30). Each case fails on the rule it replaced:
 *            - duplicate screens were counted twice (same text and controls);
 *            - "serious" counted a high issue whose evidence was never seen;
 *            - "on many screens" counted single-screen contradictions and
 *              causes made only of duplicates;
 *            - "fix these first" sorted by screen count before severity;
 *            - "vs last check" compared any older run's mean, with no
 *              threshold.
 */
import { describe, expect, it } from 'vitest'
import {
  causeScreens,
  comparableRuns,
  compareChecks,
  findDuplicates,
  isSerious,
  issueCounts,
  orderCauses,
  runModel,
  runViewport,
  scoreBand,
  screenFingerprint,
  summarizeRun,
} from '../../supabase/functions/_shared/ux-scorecard-stats.ts'
import type { UxCause } from '../../supabase/functions/_shared/ux-scorecard.ts'

const facts = (text: string, controls: string[] = []) => ({ text, controls })
const ACCOUNT = facts('Your progress this week: 12 lessons, 340 XP, streak 9 days', ['Settings', 'Stats', 'Sign out'])

describe('duplicate screens are set aside before any number', () => {
  it('the same text and controls are one screen; the first by key is kept', () => {
    const d = findDuplicates([
      { key: '/account?tab=stats', facts: ACCOUNT },
      { key: '/account', facts: ACCOUNT },
      { key: '/words', facts: facts('Your saved words: 120 words, 14 due today', ['Review']) },
    ])
    expect([...d]).toEqual([['/account?tab=stats', '/account']])
  })

  it('normalises case and spacing, but a real difference keeps two screens', () => {
    expect(screenFingerprint(facts('Hello   THERE, welcome back to the app', ['Go']))).toBe(screenFingerprint(facts('hello there, welcome back to the app', ['go'])))
    const d = findDuplicates([
      { key: '/a', facts: facts('Hello there, welcome back to the app', ['Go']) },
      { key: '/b', facts: facts('Hello there, welcome back to the app', ['Stop']) },
    ])
    expect(d.size).toBe(0)
  })

  it('screens with no text read from them are never matched on text, only on the picture', () => {
    const blank = facts('', [])
    expect(screenFingerprint(blank)).toBeNull()
    expect(findDuplicates([{ key: '/a', facts: blank }, { key: '/b', facts: blank }]).size).toBe(0)
    expect([...findDuplicates([{ key: '/b', facts: blank, pictureHash: 'abc' }, { key: '/a', facts: blank, pictureHash: 'abc' }])]).toEqual([['/b', '/a']])
  })
})

describe('serious means one thing', () => {
  it('high impact with evidence seen on the screen; a high issue not seen is "other"', () => {
    expect(isSerious({ severity: 'high', evidenceSeen: true })).toBe(true)
    expect(isSerious({ severity: 'high', evidenceSeen: false })).toBe(false)
    expect(isSerious({ severity: 'medium', evidenceSeen: true })).toBe(false)
    expect(issueCounts([{ severity: 'high', evidenceSeen: true }, { severity: 'high', evidenceSeen: false }, { severity: 'low', evidenceSeen: true }])).toEqual({ serious: 1, other: 2 })
  })
})

const cause = (patternKey: string, over: Partial<UxCause> = {}): UxCause => ({
  patternKey,
  dimension: 'copy',
  severity: 'medium',
  kind: 'shared',
  title: patternKey,
  problem: 'A real problem',
  fix: 'A real fix',
  pages: [],
  confidence: 0.9,
  evidenceSeen: true,
  ...over,
})
const pages = (...keys: string[]) => keys.map((key) => ({ key, label: key, issueTitle: 't', evidence: 'e' }))

describe('the headline', () => {
  it('a typical score (median, whole number) and three bands, duplicates left out', () => {
    expect([4, 5, 6, 7].map(scoreBand)).toEqual(['needsWork', 'ok', 'ok', 'good'])
    const sameAs = new Map([['/dup', '/a']])
    const s = summarizeRun(
      [
        { key: '/a', overall: 7, issues: [{ severity: 'high', evidenceSeen: true }] },
        { key: '/dup', overall: 7, issues: [{ severity: 'high', evidenceSeen: true }] },
        { key: '/b', overall: 5, issues: [{ severity: 'high', evidenceSeen: false }] },
        { key: '/c', overall: 3, issues: [] },
      ],
      [],
      sameAs,
    )
    expect(s).toMatchObject({ screens: 3, duplicates: 1, typical: 5, bands: { needsWork: 1, ok: 1, good: 1 }, serious: 1, other: 1 })
  })

  it('"on many screens" counts causes on two or more distinct screens; contradictions are their own count', () => {
    const sameAs = new Map([['/account?tab=stats', '/account']])
    const causes = [
      cause('ux:copy:real', { pages: pages('/a', '/b') }),
      // Only a screen and its duplicate: one screen, not many.
      cause('ux:copy:dupes-only', { pages: pages('/account', '/account?tab=stats') }),
      // A contradiction on one screen is a contradiction, not a problem on many screens.
      cause('ux:truthfulness:says-two-things', { kind: 'contradiction', pages: pages('/faq') }),
      cause('ux:copy:one-page', { kind: 'page', pages: pages('/c') }),
    ]
    expect(causeScreens(causes[1]!, sameAs)).toBe(1)
    const s = summarizeRun([], causes, sameAs)
    expect(s.manyScreens).toBe(1)
    expect(s.contradictions).toBe(1)
  })
})

describe('the order to fix causes', () => {
  it('serious first, then rank on distinct screens, not raw screen count', () => {
    const sameAs = new Map([['/a2', '/a'], ['/a3', '/a'], ['/a4', '/a']])
    const ordered = orderCauses(
      [
        // Four screens, but all duplicates of one, and medium: was first under "most screens first".
        cause('ux:copy:wide', { pages: pages('/a', '/a2', '/a3', '/a4') }),
        cause('ux:copy:two-screens', { pages: pages('/b', '/c') }),
        // High but its evidence was never seen: not serious.
        cause('ux:truthfulness:unseen', { severity: 'high', evidenceSeen: false, kind: 'page', pages: pages('/d') }),
        cause('ux:truthfulness:serious', { severity: 'high', kind: 'page', pages: pages('/e') }),
      ],
      sameAs,
    )
    // After the serious one, causeRank: medium on 2 screens (2 × 2 × 0.9) beats high on 1 unseen (3 × 1 × 0.9),
    // and four duplicates of one screen rank as one screen (2 × 1 × 0.9).
    expect(ordered.map((c) => c.patternKey)).toEqual(['ux:truthfulness:serious', 'ux:copy:two-screens', 'ux:truthfulness:unseen', 'ux:copy:wide'])
    expect(ordered.map((c) => c.screens)).toEqual([1, 2, 1, 1])
    expect(ordered[0]!.serious).toBe(true)
  })
})

describe('comparing two checks', () => {
  const run = (id: string, at: string, over: Record<string, unknown> = {}) => ({ local_run_id: id, started_at: at, platform: 'android', detail: 'app · Android · Pixel · viewport 411x914', counts: { prompt: 'v2' }, ...over })

  it('only an earlier check of the same platform, viewport and rubric version', () => {
    const now = run('now', '2026-11-30')
    expect(runViewport(now)).toBe('411x914')
    expect(comparableRuns(now, run('a', '2026-11-29'))).toBe(true)
    expect(comparableRuns(now, run('b', '2026-12-01'))).toBe(false)
    expect(comparableRuns(now, run('c', '2026-11-29', { platform: 'web' }))).toBe(false)
    expect(comparableRuns(now, run('d', '2026-11-29', { detail: 'viewport 1440x900' }))).toBe(false)
    expect(comparableRuns(now, run('e', '2026-11-29', { counts: { prompt: 'v1' } }))).toBe(false)
    expect(comparableRuns(now, run('f', '2026-11-29', { counts: null }))).toBe(false)
  })

  it('the model most pages were scored by', () => {
    expect(runModel([{ model: 'a' }, { model: 'b' }, { model: 'b' }, {}])).toBe('b')
    expect(runModel([{}, { model: null }])).toBeNull()
  })

  it('screen by screen on matching keys, duplicates out, and better or worse only at 2 points or more', () => {
    const c = compareChecks(
      [
        { key: '/a', overall: 7 },
        { key: '/b', overall: 4 },
        { key: '/c', overall: 6 },
        { key: '/new', overall: 2 },
        { key: '/dup', overall: 9 },
      ],
      new Map([['/dup', '/a']]),
      { runId: 'prev', at: '2026-11-29', pages: [{ key: '/a', overall: 5 }, { key: '/b', overall: 6 }, { key: '/c', overall: 5 }, { key: '/dup', overall: 3 }, { key: '/gone', overall: 1 }], sameAs: new Map() },
    )
    expect(c).toEqual({ runId: 'prev', at: '2026-11-29', compared: 3, better: [{ key: '/a', from: 5, to: 7 }], worse: [{ key: '/b', from: 6, to: 4 }], same: 1 })
  })
})
