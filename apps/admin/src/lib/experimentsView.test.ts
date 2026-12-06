import { describe, expect, it } from 'vitest'

import { parseVariantWeight, resolveExperimentsLandingTab } from './experimentsView'
import { EMPTY_EXPERIMENTS_STATS } from '../components/experiments/ExperimentsStatsTypes'

const withOne = { ...EMPTY_EXPERIMENTS_STATS, hasAnyProject: true, totalExperiments: 1, topPriority: 'healthy' as const }

describe('resolveExperimentsLandingTab', () => {
  it('sends a first visit to the list once an experiment exists', () => {
    expect(resolveExperimentsLandingTab(withOne)).toBe('experiments')
  })

  it('still lands an empty project on the New form', () => {
    expect(
      resolveExperimentsLandingTab({ ...EMPTY_EXPERIMENTS_STATS, hasAnyProject: true, topPriority: 'no_experiments' }),
    ).toBe('new')
  })
})

describe('parseVariantWeight', () => {
  it('accepts 0–1 and rejects blanks, NaN and out-of-range values', () => {
    expect(parseVariantWeight('0.5')).toBe(0.5)
    expect(parseVariantWeight('0')).toBe(0)
    expect(parseVariantWeight('')).toBeNull()
    expect(parseVariantWeight('abc')).toBeNull()
    expect(parseVariantWeight('1.5')).toBeNull()
  })
})
