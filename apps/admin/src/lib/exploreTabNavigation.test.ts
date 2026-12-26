import { describe, expect, it } from 'vitest'
import { EMPTY_EXPLORE_STATS } from '../components/explore/ExploreStatsTypes'
import {
  defaultTabForPrimary,
  exploreActionLabelFor,
  exploreAnswersOff,
  exploreTabSearchParams,
  primaryTabOf,
  resolveExploreLandingTab,
  resolveExploreTab,
} from './exploreTabNavigation'

describe('exploreTabSearchParams', () => {
  it('writes tab=graph explicitly so Beginner/Quickstart do not redirect away', () => {
    const next = exploreTabSearchParams(new URLSearchParams('tab=ask&project=p1'), 'graph')
    expect(next.get('tab')).toBe('graph')
    expect(next.get('project')).toBe('p1')
  })

  it('switches between other tabs', () => {
    expect(exploreTabSearchParams(new URLSearchParams(''), 'tour').get('tab')).toBe('tour')
  })
})

describe('exploreActionLabelFor', () => {
  it('names the tab the banner actually opens', () => {
    expect(exploreActionLabelFor('/explore?tab=index&project=p1')).toBe('Open Index')
    expect(exploreActionLabelFor('/explore?tab=ask&project=p1')).toBe('Open Ask')
    expect(exploreActionLabelFor('/explore?tab=graph')).toBe('Open Graph')
    expect(exploreActionLabelFor('/connect')).toBe('Open Connect')
  })
})

describe('default map view', () => {
  // 2026-12-25: the Map group opens on where the bugs are; the graph still draws a big repo as a strip.
  it('opens on the bugs, never on the graph', () => {
    expect(resolveExploreTab(null)).toBe('layers')
    expect(defaultTabForPrimary('map')).toBe('heat')
    expect(resolveExploreTab('graph')).toBe('graph')
  })

  // Unknown values share that fallback. Layers is the default map view:
  // the force graph drew 850 files as a strip (2026-10-08 review).
  it('falls back unknown tabs to layers', () => {
    expect(resolveExploreTab('bogus')).toBe('layers')
  })
})

describe('a visit without a tab', () => {
  const ready = { ...EMPTY_EXPLORE_STATS, topPriority: 'ready' as const, indexedFiles: 3, withEmbeddings: 3, codebaseIndexEnabled: true, repoUrl: 'https://github.com/o/web' }
  // 2026-12-25: the page answers where the bugs are, so that view opens, whatever fills the index.
  it('opens where the bugs are when the index can answer', () => {
    expect([exploreAnswersOff(ready), resolveExploreLandingTab(ready)]).toEqual([false, 'heat'])
    const uploaded = { ...ready, codebaseIndexEnabled: false, codeIndexUse: 'upload' as const, repoUrl: null }
    expect([exploreAnswersOff(uploaded), resolveExploreLandingTab(uploaded)]).toEqual([false, 'heat'])
  })
  it('opens it as well when only the map can answer', () => {
    const off = { ...ready, codebaseIndexEnabled: false, codeIndexUse: 'off' as const }
    expect([exploreAnswersOff(off), resolveExploreLandingTab(off)]).toEqual([true, 'heat'])
    // The switch wins over the setting of a connected app; not checked is not off.
    expect(exploreAnswersOff({ ...off, codebaseIndexEnabled: true })).toBe(true)
    expect(exploreAnswersOff({ ...off, codeIndexUse: 'unknown' })).toBe(false)
  })
  it('opens the summary when nothing is stored', () => {
    const none = { ...EMPTY_EXPLORE_STATS, topPriority: 'not_enabled' as const }
    expect([exploreAnswersOff(none), resolveExploreLandingTab(none)]).toEqual([false, 'overview'])
  })
})

describe('heat view', () => {
  it('is a Map view reachable by URL', () => {
    expect(resolveExploreTab('heat')).toBe('heat')
    expect(primaryTabOf('heat')).toBe('map')
  })
})

describe('primary groups', () => {
  it('resolves knowledge as understand primary', () => {
    expect(resolveExploreTab('knowledge')).toBe('knowledge')
    expect(primaryTabOf('knowledge')).toBe('understand')
  })

  it('defaults understand primary to ask', () => {
    expect(defaultTabForPrimary('understand')).toBe('ask')
  })
})
