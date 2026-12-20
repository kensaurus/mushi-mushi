/**
 * Review r4 P0-3 (2026-12-15), T14 and T15: one function says whose rows a number counts, and Home,
 * Promises and Judge say the same words for the same number.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countsReports, populationWords, windowWords } from './population'
import { metricScope, type PromiseHealthMetric } from './promiseHealth'
import { tileNumber } from './promiseTiles'
import { HEAT_SCOPES } from './experienceView'

const SRC = resolve(__dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

const metric = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'told_fixed_before_live', computed: true, planned: false, unit: 'count', value: 0, of: 38, windowDays: 30,
  lastAt: '2026-12-14T00:00:00Z', producedLately: true, state: 'ok', ...over,
})

describe('population words (r4 P0-3)', () => {
  it('three populations, each in its own words', () => {
    expect(populationWords('your_users')).toBe('Your users')
    expect(populationWords('everyone')).toBe('Everyone')
    expect(populationWords('all_activity')).toBe('All activity in this app')
    expect(populationWords('all_activity', { allApps: true })).toBe('All activity in all apps')
    expect(countsReports('all_activity')).toBe(false)
    expect(windowWords(30, 'closed')).toBe('closed in the last 30 days')
    expect(windowWords(null, 'fitted')).toBe('nightly')
  })

  it('T14: no other console file writes the all-activity words, and the switch uses the same words', () => {
    const others = sources(SRC).filter((p) => !p.endsWith(join('lib', 'population.ts')) && readFileSync(p, 'utf8').includes('All activity in this app'))
    expect(others).toEqual([])
    expect(HEAT_SCOPES.map((s) => s.label)).toEqual([populationWords('your_users'), populationWords('everyone')])
  })

  it('T15: a tile, the Promises table and Judge name the same population for the same number', () => {
    for (const m of [metric({ population: 'your_users' }), metric({ id: 'decisions_by_person', population: 'all_activity' }), metric({ id: 'intent_share', audience: 'everyone', population: 'everyone' })]) {
      const tile = tileNumber(m, Date.parse('2026-12-15T00:00:00Z'))
      expect(metricScope(m).startsWith(tile.population)).toBe(true)
    }
  })
})
