import { describe, expect, it } from 'vitest'
import {
  isSharedSource,
  sharedCatalogLead,
  sharedSourceGithubUrl,
  sourceFigures,
  syncStatsLine,
} from './skillSharedSource'

const SHA = 'd2199b6313f14f1d1e9be807af546df47b89871b'

describe('skillSharedSource', () => {
  it('links GitHub at the synced commit, else the branch, and refuses a bad repo', () => {
    expect(sharedSourceGithubUrl({ repo_slug: 'kensaurus/skills', ref: 'main', last_synced_sha: SHA })).toBe(
      `https://github.com/kensaurus/skills/tree/${SHA}`,
    )
    expect(sharedSourceGithubUrl({ repo_slug: 'kensaurus/skills', ref: 'release/2', last_synced_sha: null })).toBe(
      'https://github.com/kensaurus/skills/tree/release%2F2',
    )
    expect(sharedSourceGithubUrl({ repo_slug: 'javascript:alert(1)', ref: 'main', last_synced_sha: null })).toBeNull()
  })

  it('counts skills, families and chains', () => {
    expect(sourceFigures({ skills: 1174, families: 20, chains: 22 })).toEqual([['1,174', 'skills'], ['20', 'families'], ['22', 'chains']])
    expect(sourceFigures({ skills: 1, families: 1, chains: 0 })).toEqual([['1', 'skill'], ['1', 'family']])
    // This app's own source comes without families.
    expect(sourceFigures({ skills: 0 })).toEqual([['0', 'skills']])
  })

  it('says what the last sync did', () => {
    expect(syncStatsLine({ total: 174, synced: 20, unchanged: 154, skipped: 0, failed: 0 })).toBe(
      'Last sync: 20 updated, 154 unchanged',
    )
    expect(syncStatsLine({ total: 174, synced: 60, failed: 114 })).toBe('Last sync: 60 updated, 114 failed')
    expect(syncStatsLine({ total: 3, synced: 1, kept_out: 1, failed: 1 })).toBe('Last sync: 1 updated, 1 kept out, 1 failed')
    expect(syncStatsLine({ total: 0 })).toBe('Last sync: no skill files found')
    expect(syncStatsLine(null)).toBeNull()
  })

  it('tells an app without repos that the catalog still reaches it', () => {
    expect(sharedCatalogLead(0)).toContain('This app has no repos of its own')
    expect(sharedCatalogLead(2)).not.toContain('no repos')
  })

  it('tells shared rows from own rows', () => {
    expect(isSharedSource({ shared: true })).toBe(true)
    expect(isSharedSource({ shared: false })).toBe(false)
    expect(isSharedSource({})).toBe(false)
  })
})
