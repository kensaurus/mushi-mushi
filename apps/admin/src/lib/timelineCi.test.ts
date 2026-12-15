import { describe, expect, it } from 'vitest'
import { ciSummary, groupTimelineCi } from './timelineCi'
import type { UnifiedTimelineEntry } from '../components/report-detail/types'

const e = (id: string, kind: string | null, title: string, status: string, lane: UnifiedTimelineEntry['lane'] = 'fix', body: string | null = 'Build & Test'): UnifiedTimelineEntry => ({ id, lane, at: `2026-12-1${id.length}T00:00:00Z`, title, status, kind, body })

describe('CI events on the bug page fold into one line (review r4 P2-10c)', () => {
  it('folds every CI event into one item, where the first stood', () => {
    const t = [e('a', null, 'Report submitted', 'ok', 'report'), e('b', 'ci_resolved', 'CI success', 'ok', 'fix', 'Lint'), e('c', 'pr_opened', 'PR opened', 'ok'), e('d', 'ci_resolved', 'CI success', 'ok'), e('f', 'ci_resolved', 'CI cancelled', 'fail'), e('g', 'ci_started', 'CI running', 'pending')]
    const items = groupTimelineCi(t)
    expect(items.map((i) => i.type)).toEqual(['entry', 'ci', 'entry'])
    const ci = items[1] as Extract<(typeof items)[number], { type: 'ci' }>
    expect(ci.entries).toHaveLength(4)
    expect(ci.line).toBe('2 checks × 2 rounds, all passed but Build & Test cancelled once · 1 started')
    expect(ci.failed).toBe(true)
  })

  it('leaves one or two CI events as they are', () => {
    expect(groupTimelineCi([e('b', 'ci_resolved', 'CI success', 'ok')]).map((i) => i.type)).toEqual(['entry'])
  })

  it('says one check in the singular', () => {
    expect(ciSummary([{ kind: 'ci_resolved', title: 'CI success', status: 'ok', body: 'Lint' }]).line).toBe('1 check × 1 round, all passed')
  })
})
