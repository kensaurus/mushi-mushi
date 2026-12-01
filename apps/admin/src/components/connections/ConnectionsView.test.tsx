import { describe, expect, it } from 'vitest'
import { attentionLine, visibleRows, type AppConnections } from './ConnectionsView'

const ok = { state: 'ok' as const, reason: 'Fine.', fix: null }
const app = (over: Partial<AppConnections> = {}): AppConnections => ({
  projectId: 'p1',
  name: 'Alpha',
  canManage: true,
  repo: 'acme/alpha',
  github: ok,
  sentry: { state: 'off', reason: 'Not connected.', fix: null },
  fixAgent: ok,
  screens: ok,
  needsAttention: false,
  ...over,
})

describe('Connections', () => {
  it('Home says how many apps need attention, and nothing when none does', () => {
    expect(attentionLine({ needsAttention: 0 })).toBeNull()
    expect(attentionLine(null)).toBeNull()
    expect(attentionLine({ needsAttention: 1 })).toBe('1 app needs attention')
    expect(attentionLine({ needsAttention: 3 })).toBe('3 apps need attention')
  })

  it('an app shows only what to fix; one that works collapses to "Working"', () => {
    expect(visibleRows(app())).toEqual([])
    const broken = app({ github: { state: 'problem', reason: 'GitHub refused.', fix: { kind: 'share_github', fromProjectId: 'p2', fromName: 'Beta', label: 'Use the same GitHub access as Beta' } } })
    expect(visibleRows(broken).map((r) => r.label)).toEqual(['GitHub'])
  })
})
