/**
 * FILE: apps/admin/src/lib/releaseStations.test.ts
 * PURPOSE: The client's copy of the release stations names them like the
 *          server (_shared/project-home.ts buildStations): "Fixes", not
 *          "Fix PRs" (the count includes reports with no PR yet), and
 *          "Waiting to merge", not "In train" (journey walk, 2026-11-28).
 */

import { describe, expect, it } from 'vitest'
import { releaseProgress, stationsFromStages } from './releaseStations'

describe('stationsFromStages', () => {
  it('adds the pr and review stages into Fixes, and names every station in plain words', () => {
    const stations = stationsFromStages([
      { id: 'pr', count: 2, stuck: 1 },
      { id: 'review', count: 3, stuck: 2 },
      { id: 'train', count: 4, stuck: 0 },
    ] as never)
    expect(stations.map((s) => [s.label, s.count, s.stuck])).toEqual([
      ['Waiting for a fix', 0, 0],
      ['Being written or reviewed', 5, 3],
      ['CI', 0, 0],
      ['Waiting to merge', 4, 0],
      ['Merged, not deployed yet', 0, 0],
      ['Fixes deployed', 0, 0],
    ])
  })
})

// ADR 0131 N4: one definition of "in progress" for Home's release line and its stations.
describe('releaseProgress', () => {
  const st = (id: 'waiting' | 'fix' | 'ci' | 'train' | 'merged' | 'deployed', count: number, stuck: number, failed = 0) => ({ id, count, stuck, failed })
  it('counts stuck waiting bugs and started work, never failed runs, waiting-only bugs or deployed fixes', () => {
    // yen-yen Home 2026-12-08: 24 + (19 - 18) + 0 + 0 + 3 = 28, all of it stuck.
    expect(releaseProgress([st('waiting', 29, 24), st('fix', 19, 1, 18), st('ci', 0, 0), st('train', 0, 0), st('merged', 3, 3), st('deployed', 1, 0)])).toEqual({ inProgress: 28, stuck: 28 })
  })
  it('a merged fix is done when the app has no live site (no deploy station)', () => {
    expect(releaseProgress([st('fix', 2, 0), st('merged', 5, 0)])).toEqual({ inProgress: 2, stuck: 0 })
    expect(releaseProgress([st('fix', 2, 0), st('merged', 5, 0), st('deployed', 0, 0)])).toEqual({ inProgress: 7, stuck: 0 })
  })
})

// Lead's walk 2026-12-10 (mushi-mushi Home): "14 stuck" over "Waiting for a fix 11 stuck", "Being
// written or reviewed 2 · all stuck" and "Merged, not deployed yet 0 · all stuck" (one held revert).
describe('a held revert, listed at one station and counted at another', () => {
  it("is named apart as a revert; a station's stuck is never more than its number", () => {
    const stations = stationsFromStages([
      { id: 'triaged', count: 16, stuck: 11 },
      { id: 'pr', count: 2, stuck: 2 },
      { id: 'merged', count: 0, stuck: 1, stuckApart: 1 },
    ] as never)
    const merged = stations.find((s) => s.id === 'merged')!
    expect(merged).toMatchObject({ count: 0, stuck: 0, reverts: 1 })
    for (const s of stations) expect(s.stuck).toBeLessThanOrEqual(s.count - (s.failed ?? 0))
  })
  it('the line still says every stuck item the stations say, reverts included (ADR 0131 N4)', () => {
    const stations = stationsFromStages([
      { id: 'triaged', count: 16, stuck: 11 },
      { id: 'pr', count: 2, stuck: 2 },
      { id: 'merged', count: 0, stuck: 1, stuckApart: 1 },
    ] as never)
    expect(releaseProgress(stations).stuck).toBe(14)
  })
})
