import { describe, expect, it } from 'vitest'
import { appStatusWord, attentionLine, connectionsHeadline, connectionsRetryLine, headerLine, visibleRows, type AppConnections, type ConnectionsData } from './ConnectionsView'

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
    expect(appStatusWord(app())).toBe('Working')
    const broken = app({ github: { state: 'problem', reason: 'GitHub refused.', fix: { kind: 'share_github', fromProjectId: 'p2', fromName: 'Beta', label: 'Use the same GitHub access as Beta' } } })
    expect(visibleRows(broken).map((r) => r.label)).toEqual(['GitHub'])
    expect(appStatusWord(broken)).toBe('1 problem')
  })

  it('a failed check reads Not checked, and a warning on another app stays the headline', () => {
    const unread = app({ fixAgent: { state: 'unknown', reason: 'Not checked: Mushi could not check the fix agent.', fix: null } })
    expect(appStatusWord(unread)).toBe('Not checked')
    const page: ConnectionsData = { apps: [unread], needsAttention: 0, truncated: false, checks: { health: 'ok', workers: 'not_checked' } }
    expect(connectionsHeadline(page)).toBe('Not checked')
    expect(connectionsHeadline({ ...page, checks: undefined })).toBe('Not checked')
    const quiet: ConnectionsData = {
      apps: [app()],
      needsAttention: 0,
      truncated: false,
      checks: { health: 'not_checked', workers: 'ok' },
    }
    expect(connectionsHeadline(quiet)).toBe('Not checked')
    expect(connectionsHeadline({ apps: [app()], needsAttention: 0 })).toBe('Every app works.')
    const warned: ConnectionsData = {
      apps: [app({ needsAttention: true, fixAgent: { state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.', fix: null } })],
      needsAttention: 1,
      truncated: false,
      checks: { health: 'ok', workers: 'not_checked' },
    }
    expect(connectionsHeadline(warned)).toBe('1 app needs attention')
    expect(connectionsRetryLine(warned)).toBe('Not checked. Check again.')
    expect(connectionsRetryLine(page)).toBeNull()
  })

  it('the header shows the count, and Not checked when a check did not finish and the count is zero', () => {
    const fine: ConnectionsData = { apps: [app()], needsAttention: 0, truncated: false, checks: { health: 'ok', workers: 'ok' } }
    expect(headerLine(fine)).toBeNull()
    expect(headerLine(null)).toBeNull()
    expect(headerLine({ ...fine, checks: { health: 'not_checked', workers: 'ok' } })).toBe('Not checked')
    expect(headerLine({ ...fine, checks: { health: 'ok', workers: 'not_checked' } })).toBe('Not checked')
    const unread = app({ fixAgent: { state: 'unknown', reason: 'Not checked: Mushi could not read the Cursor key.', fix: null } })
    expect(headerLine({ apps: [unread], needsAttention: 0, truncated: false, checks: { health: 'ok', workers: 'ok' } })).toBe('Not checked')
    expect(headerLine({
      apps: [app({ needsAttention: true, fixAgent: { state: 'problem', reason: 'Auto-fix is on, but no fix agent is set up.', fix: null } })],
      needsAttention: 1,
      truncated: false,
      checks: { health: 'not_checked', workers: 'ok' },
    })).toBe('1 app needs attention')
  })
})
