/**
 * FILE: sentry-noise.test.ts
 * PURPOSE: Which Sentry issues are bugs, which are signals, which a project
 *          chose not to file (ADR 0076), and the settings that say so. The
 *          defaults keep existing projects' intake as it was, except rage /
 *          dead clicks and web vitals.
 */

import { describe, it, expect } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const n = await import('../../supabase/functions/_shared/sentry-noise.ts')
const seer = await import('../../supabase/functions/_shared/seer.ts')

const DEFAULTS = n.DEFAULT_SENTRY_NOISE_POLICY

describe('classifySentryNoise, defaults', () => {
  it('files a thrown error as a bug at every level, in every environment, whatever its counts', () => {
    for (const level of ['debug', 'info', 'warning', 'error', 'fatal', undefined]) {
      expect(n.classifySentryNoise({ title: 'TypeError: x is undefined', level, environment: 'staging', count: '1', userCount: 0 })).toEqual({ file: 'bug' })
    }
  })

  it('files rage / dead clicks and Sentry web vitals as signals', () => {
    expect(n.classifySentryNoise({ title: 'Rage click: 3x on button[Play]' })).toEqual({ file: 'signal', kind: 'behaviour', reason: 'signal_behaviour' })
    expect(n.classifySentryNoise({ title: 'Dead tap on Save' })).toMatchObject({ file: 'signal', kind: 'behaviour' })
    for (const title of ['Poor INP: 624.0 on /literacy/u1', 'Poor CLS', 'poor lcp on /', 'Poor TTFB: 2.1s', 'Poor FCP', 'Poor FID']) {
      expect(n.classifySentryNoise({ title }), title).toEqual({ file: 'signal', kind: 'web_vital', reason: 'signal_web_vital' })
    }
    // Not a web vital: only Sentry's own titles count.
    expect(n.classifySentryNoise({ title: 'Error: poorly formed input' })).toEqual({ file: 'bug' })
  })
})

describe('classifySentryNoise, project settings', () => {
  it('web vitals stay bugs when the project turns that off; behaviour guesses stay signals regardless', () => {
    const p = { ...DEFAULTS, webVitalsAsSignals: false }
    expect(n.classifySentryNoise({ title: 'Poor INP: 624.0 on /x' }, p)).toEqual({ file: 'bug' })
    expect(n.classifySentryNoise({ title: 'Rage click: 3x on a' }, p)).toMatchObject({ file: 'signal', kind: 'behaviour' })
  })

  it('title patterns match case-insensitive text, not regular expressions', () => {
    const p = { ...DEFAULTS, titlePatterns: ['Failed to download from', 'gateway timeout', '(.*)'] }
    expect(n.classifySentryNoise({ title: 'Error: Failed to download from https://u.expo.dev/x' }, p)).toMatchObject({ file: 'signal', kind: 'title_pattern' })
    expect(n.classifySentryNoise({ title: 'HTTP 504 Gateway Timeout' }, p)).toMatchObject({ file: 'signal', kind: 'title_pattern' })
    expect(n.classifySentryNoise({ title: 'TypeError: a is b' }, p)).toEqual({ file: 'bug' })
  })

  it('a level floor and an environment allowlist leave issues out (counted by the caller)', () => {
    const p = { ...DEFAULTS, minLevel: 'error' as const, environments: ['production'] }
    expect(n.classifySentryNoise({ title: 'x', level: 'warning', environment: 'production' }, p)).toEqual({ file: 'none', reason: 'below_min_level' })
    expect(n.classifySentryNoise({ title: 'x', level: 'error', environment: 'Staging' }, p)).toEqual({ file: 'none', reason: 'environment_filtered' })
    expect(n.classifySentryNoise({ title: 'x', level: 'fatal', environment: 'PRODUCTION' }, p)).toEqual({ file: 'bug' })
    // No environment on the issue: filed.
    expect(n.classifySentryNoise({ title: 'x', level: 'error' }, p)).toEqual({ file: 'bug' })
  })

  it('an issue under the event or user minimum waits in Signals; unknown counts pass', () => {
    const p = { ...DEFAULTS, minEvents: 3, minUsers: 2 }
    expect(n.classifySentryNoise({ title: 'x', count: '2', userCount: 5 }, p)).toEqual({ file: 'signal', kind: 'below_threshold', reason: 'signal_below_threshold' })
    expect(n.classifySentryNoise({ title: 'x', count: '9', userCount: 1 }, p)).toMatchObject({ kind: 'below_threshold' })
    expect(n.classifySentryNoise({ title: 'x', count: '3', userCount: 2 }, p)).toEqual({ file: 'bug' })
    expect(n.classifySentryNoise({ title: 'x' }, p)).toEqual({ file: 'bug' })
    expect(n.sentryCountsKnown({})).toBe(false)
    expect(n.sentryCountsKnown({ count: '4' })).toBe(true)
  })
})

describe('settings', () => {
  it('reads a project_settings row, defaults when the row or a column is missing', () => {
    expect(n.noisePolicyFromRow(null)).toEqual(DEFAULTS)
    expect(n.noisePolicyFromRow({ sentry_signal_web_vitals: false, sentry_min_level: 'nonsense', sentry_min_events: 0 })).toEqual({ ...DEFAULTS, webVitalsAsSignals: false })
    expect(n.sentryPolicyFromRow(null)).toMatchObject({ verdictComments: true, archiveNotActionable: true, assignee: null, webVitalsAsSignals: true })
  })

  it('a PUT body becomes the columns it names; empty clears; bad values are refused in plain words', () => {
    expect(n.parseSentryPolicyPatch({ verdictComments: false, minEvents: '5', titlePatterns: ['a', ' a ', 'b'], minLevel: '', assignee: 'team:12' })).toEqual({
      ok: true,
      patch: {
        sentry_verdict_comments: false,
        sentry_min_events: 5,
        sentry_signal_title_patterns: ['a', 'b'],
        sentry_min_level: null,
        sentry_assignee: 'team:12',
      },
    })
    expect(n.parseSentryPolicyPatch({ environments: null })).toEqual({ ok: true, patch: { sentry_environments: [] } })
    expect(n.parseSentryPolicyPatch({ minEvents: 0 })).toMatchObject({ ok: false })
    expect(n.parseSentryPolicyPatch({ minLevel: 'critical' })).toMatchObject({ ok: false })
    expect(n.parseSentryPolicyPatch({ assignee: 'two words' })).toMatchObject({ ok: false })
    expect(n.parseSentryPolicyPatch({ archiveNotActionable: 'yes' })).toMatchObject({ ok: false })
    expect(n.parseSentryPolicyPatch({ titlePatterns: Array.from({ length: 21 }, (_, i) => `p${i}`) })).toMatchObject({ ok: false })
    expect(n.parseSentryPolicyPatch({})).toMatchObject({ ok: false, message: 'Nothing to change.' })
    expect(n.parseSentryPolicyPatch([])).toMatchObject({ ok: false })
  })

  it('the assignee rule is the migration CHECK', () => {
    for (const ok of ['user:1', 'team:42', 'kenji', 'a.b+c@example.com']) expect(n.SENTRY_ASSIGNEE_RE.test(ok), ok).toBe(true)
    for (const bad of ['user:abc', 'two words', '', 'x'.repeat(255)]) expect(n.SENTRY_ASSIGNEE_RE.test(bad), bad).toBe(false)
  })

  it('sums the last days of intake counts per reason, largest first', () => {
    expect(
      n.summarizeIntakeCounts([
        { reason: 'signal_web_vital', n: 2 },
        { reason: 'other_project_dropped', n: 5 },
        { reason: 'signal_web_vital', n: 4 },
        { reason: 'x', n: 0 },
        { reason: null, n: 3 },
      ]),
    ).toEqual([
      { reason: 'signal_web_vital', count: 6 },
      { reason: 'other_project_dropped', count: 5 },
    ])
  })
})

describe('seerIssuesForProject', () => {
  it('keeps only the polled Sentry project’s issues (and ones that name none)', () => {
    const issues = [
      { id: '1', shortId: 'A-1', permalink: '', project: { slug: 'glot-it' } },
      { id: '2', shortId: 'B-1', permalink: '', project: { slug: 'the-wanting-mind' } },
      { id: '3', shortId: 'A-2', permalink: '' },
    ]
    expect(seer.seerIssuesForProject(issues, 'glot-it').map((i) => i.id)).toEqual(['1', '3'])
  })
})
