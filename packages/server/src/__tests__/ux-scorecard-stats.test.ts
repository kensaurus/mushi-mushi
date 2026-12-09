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
 *          And the 2026-12-01 live walk:
 *            - one cause read serious on two screens and other on a third;
 *            - "Seen on 6 screens" counted pages the grouping model only named;
 *            - the serious tile counted issues (3) while the list showed causes (2);
 *            - two checks of one build read as "better" and "worse".
 */
import { describe, expect, it } from 'vitest'
import {
  causeScreens,
  comparableRuns,
  compareCandidates,
  compareChecks,
  consolidateCauses,
  contradictionOnScreen,
  findDuplicates,
  issueCauseIndex,
  runBuild,
  SCORE_MARGIN,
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
      // Serious and other count causes, the rows the list shows: one cause on a screen and its duplicate is one.
      [cause('ux:copy:seen', { severity: 'high', pages: pages('/a', '/dup') }), cause('ux:copy:unseen', { severity: 'high', evidenceSeen: false, pages: pages('/b') })],
      sameAs,
    )
    expect(s).toMatchObject({ screens: 3, duplicates: 1, typical: 5, bands: { needsWork: 1, ok: 1, good: 1 }, serious: 1, other: 1 })
  })

  it('"on many screens" counts every cause on two or more distinct screens, a contradiction too; contradictions are also their own count', () => {
    const sameAs = new Map([['/account?tab=stats', '/account']])
    const causes = [
      cause('ux:copy:real', { pages: pages('/a', '/b') }),
      // Only a screen and its duplicate: one screen, not many.
      cause('ux:copy:dupes-only', { pages: pages('/account', '/account?tab=stats') }),
      // A contradiction on one screen is a contradiction, not a problem on many screens.
      cause('ux:truthfulness:says-two-things', { kind: 'contradiction', pages: pages('/faq') }),
      // Owner's re-check 2026-12-01: the tile said 12 where 13 rows read "Seen on N screens"; the 13th was this kind.
      cause('ux:truthfulness:two-lengths', { kind: 'contradiction', pages: pages('/en/epilogue', '/ja/epilogue') }),
      cause('ux:copy:one-page', { kind: 'page', pages: pages('/c') }),
    ]
    expect(causeScreens(causes[1]!, sameAs)).toBe(1)
    const s = summarizeRun([], causes, sameAs)
    expect(s.manyScreens).toBe(2)
    expect(s.contradictions).toBe(2)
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
    expect(c).toMatchObject({ runId: 'prev', at: '2026-11-29', compared: 3, better: [{ key: '/a', from: 5, to: 7 }], worse: [{ key: '/b', from: 6, to: 4 }], same: 1, margin: SCORE_MARGIN })
  })

  const cur = [{ key: '/a', overall: 7 }, { key: '/b', overall: 3 }]
  const prev = (build: string | null) => ({ runId: 'prev', at: '2026-11-29', pages: [{ key: '/a', overall: 4 }, { key: '/b', overall: 6 }], sameAs: new Map<string, string>(), build })

  it('two checks of the same build are review noise, never better or worse for users', () => {
    const c = compareChecks(cur, new Map(), prev('1.4.0 (812)'), '1.4.0 (812)')
    expect(c.verdict).toBe('noise')
    expect(c.summary).toBe('Same version: differences come from the review, not your app.')
    // The moves are still listed, for the reviewer, under the noise verdict.
    expect(c.better.length + c.worse.length).toBe(2)
  })

  it('a missing version on either side is noise too; two different builds are changes', () => {
    expect(compareChecks(cur, new Map(), prev(null), null)).toMatchObject({ verdict: 'noise', summary: expect.stringMatching(/^Neither check recorded an app version/) })
    expect(compareChecks(cur, new Map(), prev(null), '1.4.0')).toMatchObject({ verdict: 'noise', summary: expect.stringMatching(/^One check has no app version/) })
    const c = compareChecks(cur, new Map(), prev('1.3.0'), '1.4.0')
    expect(c).toMatchObject({ verdict: 'changes', currentBuild: '1.4.0', previousBuild: '1.3.0' })
    expect(c.summary).toBe('1.3.0 → 1.4.0: 1 better, 1 worse, 0 within ±2.')
  })

  it('a build label joins version, build number, OTA and commit', () => {
    expect(runBuild({ app_version: '1.4.0', build_number: '812', ota_id: 'ota.3', commit_sha: 'abcdef1234' })).toBe('1.4.0 (812) ota.3 abcdef1')
    expect(runBuild({ app_version: null, build_number: null })).toBeNull()
    expect(runBuild(null)).toBeNull()
  })
})

describe('one cause, one severity, its real screens (live walk 2026-12-01)', () => {
  const issue = (title: string, severity: 'high' | 'medium' | 'low', evidenceSeen = true, evidence = `"${title}" on the page`) => ({ title, severity, evidenceSeen, evidence })
  const screens = [
    { key: '/a', label: 'A', issues: [issue('Words run together', 'high')] },
    { key: '/b', label: 'B', issues: [issue('Words run together', 'high')] },
    { key: '/c', label: 'C', issues: [issue('Words run together', 'medium')] },
    { key: '/d', label: 'D', issues: [] },
    { key: '/e', label: 'E', issues: [] },
    { key: '/f', label: 'F', issues: [] },
  ]
  const on = (key: string, issueTitle = 'Words run together') => ({ key, label: key, issueTitle, evidence: '' })

  it('one severity per cause (the highest finding), one cause for the same title, screens that carry it only', () => {
    const causes = [
      // The grouping model named six pages; three carry the finding.
      cause('ux:copy:words-run-together', { title: 'Words run together (article renderer)', severity: 'medium', pages: [on('/a'), on('/b'), on('/d', 'Words run together (article renderer)'), on('/e', 'x'), on('/f', 'y')] }),
      // The same cause again, on the third screen, as a one-page cause with a different key.
      cause('ux:copy:c-words-run-together', { title: 'Words run together', kind: 'page', severity: 'medium', pages: [on('/c')] }),
    ]
    const out = consolidateCauses(causes, screens, new Map())
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ patternKey: 'ux:copy:words-run-together', severity: 'high', serious: true, screens: 3, kind: 'shared' })
    expect(out[0]!.screenList.map((s) => s.key).sort()).toEqual(['/a', '/b', '/c'])
    // Every finding of the cause reads with its one severity on its screen.
    const idx = issueCauseIndex(out)
    expect(idx.get('/c|Words run together')).toMatchObject({ causeKey: 'ux:copy:words-run-together', severity: 'high', serious: true })
    // The serious tile counts the cause once, as the list shows it.
    expect(summarizeRun([], out, new Map())).toMatchObject({ serious: 1, other: 0, manyScreens: 1 })
  })

  it('a high finding whose evidence was never seen is not serious; a cause no screen carries is dropped', () => {
    const out = consolidateCauses(
      [cause('ux:copy:unseen', { title: 'Unseen', severity: 'high', pages: [on('/a', 'Unseen')] }), cause('ux:copy:ghost', { title: 'Ghost', pages: [on('/d', 'Ghost')] })],
      [{ key: '/a', label: 'A', issues: [issue('Unseen', 'high', false)] }, { key: '/d', label: 'D', issues: [] }],
      new Map(),
    )
    expect(out.map((c) => c.patternKey)).toEqual(['ux:copy:unseen'])
    expect(out[0]).toMatchObject({ serious: false, severity: 'high', evidenceSeen: false })
  })

  it('a contradiction keeps its pages; duplicates count once; no screens given keeps causes as stored', () => {
    const contra = cause('ux:truthfulness:two-answers', { kind: 'contradiction', severity: 'high', pages: [on('/d', 'Says done'), on('/e', 'Says not run')] })
    expect(consolidateCauses([contra], screens, new Map())[0]).toMatchObject({ screens: 2, severity: 'high', serious: true })
    const dup = consolidateCauses([cause('ux:copy:x', { pages: [on('/a'), on('/b')] })], screens, new Map([['/b', '/a']]))
    expect(dup[0]).toMatchObject({ screens: 1, screenList: [{ key: '/a', label: 'A' }] })
    expect(consolidateCauses([cause('ux:copy:old', { pages: pages('/q', '/r') })], [], new Map())[0]!.screens).toBe(2)
  })

  it('a contradiction lists a screen only when its evidence is on it (R15: the Japanese preface quoted the epilogue count)', () => {
    const f = (text: string) => ({ text, title: '', headings: [], controls: [] })
    const shown = [
      { key: '/en/epilogue', label: 'En epilogue', issues: [], facts: f('Epilogue 21 min read · 4,717 words') },
      { key: '/ja/epilogue', label: 'Ja epilogue', issues: [], facts: f('エピローグ 約 21 分 · 4,717 文字') },
      { key: '/en/preface', label: 'En preface', issues: [], facts: f('Preface 6 min read · 1,360 words') },
      { key: '/ja/preface', label: 'Ja preface', issues: [], facts: f('序文 約 6 分 · 1,360 文字') },
    ]
    const lengths = cause('ux:consistency:localized-reader-length-metadata', {
      kind: 'contradiction',
      title: 'Japanese lengths match English word counts',
      pages: [
        { key: '/en/epilogue', label: 'En epilogue', issueTitle: 'Japanese lengths match English word counts', evidence: 'Epilogue: 4,717 words in English and 4,717 characters in Japanese' },
        { key: '/en/preface', label: 'En preface', issueTitle: 'Japanese lengths match English word counts', evidence: 'Preface: 1,360 words in English and 1,360 characters in Japanese' },
        { key: '/ja/epilogue', label: 'Ja epilogue', issueTitle: 'Japanese lengths match English word counts', evidence: 'Epilogue: 4,717 words in English and 4,717 characters in Japanese' },
        { key: '/ja/preface', label: 'Ja preface', issueTitle: 'Japanese lengths match English word counts', evidence: 'Epilogue: 4,717 words in English and 4,717 characters in Japanese' },
      ],
    })
    const out = consolidateCauses([lengths], shown, new Map())
    expect(out[0]!.screenList.map((s) => s.key)).toEqual(['/en/epilogue', '/en/preface', '/ja/epilogue'])
    expect(contradictionOnScreen('"Not run yet" on the checks card', f('Scheduled tests: Not run yet'))).toBe(true)
    expect(contradictionOnScreen('Says two things', f('Nothing like it here'))).toBe(false)
    // No facts kept (an old run), or a picture with no words read from it: listed, as before.
    expect(contradictionOnScreen('anything', null)).toBe(true)
    const blank = { text: '', title: 'Home', headings: [], controls: [] }
    const two = consolidateCauses(
      [cause('ux:truthfulness:two-totals', { kind: 'contradiction', pages: [{ key: '/a', label: 'A', issueTitle: 't', evidence: 'Total 120 here, 140 there' }, { key: '/b', label: 'B', issueTitle: 't', evidence: 'Total 140' }] })],
      [{ key: '/a', label: 'A', issues: [], facts: blank }, { key: '/b', label: 'B', issues: [], facts: blank }],
      new Map(),
    )
    expect(two[0]!.screenList.map((s) => s.key)).toEqual(['/a', '/b'])
  })
})

describe('the compare header uses a full earlier check (F30, owner walk 2026-12-09)', () => {
  const run = (id: string, day: string) => ({ id, local_run_id: id, started_at: `2026-12-0${day}T10:00:00Z`, platform: 'web', detail: 'viewport 1440x900', counts: { prompt: 'v7' } })
  const headline = run('full-4', '4')
  const partialNewer = run('partial-5', '5')
  const shown = run('new-8', '8')

  it('skips a newer partial check and compares with the fuller one before it', () => {
    const list = [shown, partialNewer, headline]
    expect(compareCandidates(shown, list, new Set(['partial-5'])).map((r) => r.id)).toEqual(['full-4'])
  })

  it('still takes the newest earlier check when none is partial', () => {
    const list = [shown, partialNewer, headline]
    expect(compareCandidates(shown, list, new Set()).map((r) => r.id)).toEqual(['partial-5', 'full-4'])
  })

  it('never offers the shown check itself or a later one', () => {
    expect(compareCandidates(headline, [shown, partialNewer, headline], new Set()).map((r) => r.id)).toEqual([])
  })
})
