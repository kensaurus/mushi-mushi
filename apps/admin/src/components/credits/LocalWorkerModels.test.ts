import { describe, expect, it } from 'vitest'
import { groupIdleLanes } from './LocalWorkerModels'
import type { WorkerLane } from '../../lib/workers'

describe('groupIdleLanes', () => {
  const lane = (id: string, hostId: string) => ({ id, hostId, name: id, projectName: 'app', config: {} }) as unknown as WorkerLane
  const names: Record<string, string> = { h1: 'host-a', h2: 'host-b' }
  const hostName = (id: string) => names[id] ?? 'unknown machine'

  // Fresh-eyes 2026-11-18: 19 rows that all said "offline" with the same model.
  it('groups offline lanes by machine and keeps the lanes taking reports as rows', () => {
    const lanes = [lane('a', 'h1'), lane('b', 'h1'), lane('c', 'h2'), lane('d', 'h3')]
    const now = (l: WorkerLane) => (l.id === 'd' ? 'taking' : 'offline') as 'taking' | 'offline'
    const { live, groups } = groupIdleLanes(lanes, now, hostName)
    expect(live.map((l) => l.id)).toEqual(['d'])
    expect(groups.map((g) => [g.host, g.now, g.lanes.length])).toEqual([
      ['host-a', 'offline', 2],
      ['host-b', 'offline', 1],
    ])
  })

  // Scorecard 2026-12-03 C7: 25 rows of "paused or draining" were listed one by one below the
  // offline lines, pushing skill runs and Firecrawl below the fold.
  it('groups paused lanes by machine too, after the offline ones', () => {
    const lanes = [lane('p1', 'h2'), lane('o1', 'h1'), lane('p2', 'h2'), lane('t', 'h2')]
    const now = (l: WorkerLane) => (l.id.startsWith('p') ? 'paused' : l.id === 't' ? 'taking' : 'offline') as 'taking' | 'paused' | 'offline'
    const { live, groups } = groupIdleLanes(lanes, now, hostName)
    expect(live.map((l) => l.id)).toEqual(['t'])
    expect(groups.map((g) => [g.host, g.now, g.lanes.map((l) => l.id)])).toEqual([
      ['host-a', 'offline', ['o1']],
      ['host-b', 'paused', ['p1', 'p2']],
    ])
  })
})
