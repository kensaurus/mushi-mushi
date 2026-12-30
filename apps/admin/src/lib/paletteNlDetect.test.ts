/**
 * FILE: apps/admin/src/lib/paletteNlDetect.test.ts
 * PURPOSE: Unit tests for Cmd+K NL detection and live-search gating.
 */

import { describe, expect, it } from 'vitest'
import { isNavigateQuery, shouldRunPaletteLiveSearch } from './paletteNlDetect'

describe('isNavigateQuery', () => {
  it('detects question starters', () => {
    expect(isNavigateQuery('how do I connect GitHub?')).toBe(true)
    expect(isNavigateQuery('where do I triage')).toBe(true)
  })

  it('detects long natural phrases', () => {
    expect(
      isNavigateQuery('show me the page for reviewing pull requests'),
    ).toBe(true)
  })

  it('rejects short keyword search', () => {
    expect(isNavigateQuery('reports')).toBe(false)
    expect(isNavigateQuery('fix pr')).toBe(false)
  })

  it('reads a job as a place to open, not a question', () => {
    for (const q of ['connect slack', 'set up', 'install sdk', 'triage', 'setup', 'whatsapp', 'howto']) {
      expect(isNavigateQuery(q), q).toBe(false)
    }
  })
})

describe('shouldRunPaletteLiveSearch', () => {
  it('runs for short keyword queries', () => {
    expect(shouldRunPaletteLiveSearch('checkout bug')).toBe(true)
  })

  it('skips NL assist queries', () => {
    expect(shouldRunPaletteLiveSearch('how do I connect GitHub?')).toBe(false)
  })

  it('looks a long sentence up too: a pasted bug title found nothing before', () => {
    expect(shouldRunPaletteLiveSearch('Checkout button does nothing on Safari')).toBe(true)
  })

  it('skips while composing mentions or slash commands', () => {
    expect(
      shouldRunPaletteLiveSearch('@page:rep', { composingMention: true }),
    ).toBe(false)
    expect(
      shouldRunPaletteLiveSearch('/howto', { composingSlash: true }),
    ).toBe(false)
  })
})
