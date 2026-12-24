/**
 * FILE: packages/ux/src/score-cache-copies.test.ts
 * PURPOSE: What makes two captures the same page to score lives in two copies: the uploader's order
 *          (packages/ux) and the server's score cache (functions/_shared). The same cases run through
 *          both, so an "after" never waits for a "before" whose score it cannot reuse.
 */
import { describe, expect, it } from 'vitest'
import type { UxPageFacts } from './scorecard-rubric.js'
import { scoredWords } from './upload.js'
import { scoreCacheInput } from '../../server/supabase/functions/_shared/ux-score-cache.ts'

const page: UxPageFacts = {
  key: '/__base__/settings',
  path: '/settings',
  label: 'Settings',
  title: 'Settings',
  breadcrumb: 'Home / Settings',
  headings: ['Settings'],
  text: 'Checks: 7 of 7 passed vdev (2026.12.14.1104)',
  controls: ['Save', 'About v1.4.0 (2026.12.14.1104)'],
  settleMs: 900,
  axe: { critical: 0, serious: 1, rules: ['label', 'region'] },
  overflowX: false,
  consoleErrors: 0,
  cls: 0,
  viewport: { width: 1440, height: 900 },
}

const cases: Array<[name: string, other: Partial<UxPageFacts>, same: boolean]> = [
  ['the other side of a pair', { key: '/__head__/settings', label: 'x' }, true],
  ['a slower load, another early text', { settleMs: 4000, cls: 0.3, earlyText: 'Loading' }, true],
  ['another build time', { text: 'Checks: 7 of 7 passed vdev (2026.12.15.0932)', controls: ['Save', 'About v1.4.0 (2026.12.15.0932)'] }, true],
  ['the same rules in another order', { axe: { critical: 0, serious: 1, rules: ['region', 'label'] } }, true],
  ['another word', { text: 'Checks: 6 of 7 passed vdev (2026.12.14.1104)' }, false],
  ['another version', { controls: ['Save', 'About v1.5.0 (2026.12.14.1104)'] }, false],
  ['a build time with no version label', { text: 'Checks: 7 of 7 passed Backup (2026.12.14.1104)' }, false],
  ['another title', { title: 'Your settings' }, false],
  ['another breadcrumb', { breadcrumb: undefined }, false],
  ['another heading', { headings: ['Settings', 'Danger zone'] }, false],
  ['another path', { path: '/me' }, false],
  ['another width', { viewport: { width: 390, height: 900 } }, false],
  ['axe did not run', { axe: null }, false],
  ['another axe count', { axe: { critical: 1, serious: 1, rules: ['label', 'region'] } }, false],
  ['sideways scroll', { overflowX: true }, false],
  ['a console error', { consoleErrors: 2 }, false],
]

describe('the two copies of "the same page to score" agree', () => {
  it.each(cases)('%s', (_name, other, same) => {
    const b = { ...page, ...other }
    expect(scoreCacheInput(page, 'a1b2c3d4e5f60718') === scoreCacheInput(b, 'a1b2c3d4e5f60718')).toBe(same)
    expect(scoredWords(page) === scoredWords(b)).toBe(same)
  })
})
