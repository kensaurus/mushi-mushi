import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: page.data, error: null, loading: false, isValidating: false, reload: () => {} }) }))
vi.mock('../../lib/useRecheckOnFocus', () => ({ useRecheckOnFocus: () => {} }))

import { appStateWord, attentionLine, ConnectionsAttentionLink, ConnectionsView, unreadLine, useConnectionsAttention, visibleRows, type AppConnections } from './ConnectionsView'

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

// Report 5a140227: a key that could not be read is neither "no fix agent" nor "Every app works".
describe('a connection that could not be read', () => {
  const unread = { state: 'unknown' as const, reason: 'Its Cursor key could not be read just now.', fix: null, readFailed: true as const }
  const broken = { state: 'problem' as const, reason: 'GitHub refused.', fix: null }
  /** As Home's header has it (DashboardPage): the link only where there is a line. */
  const Header = () => {
    const line = useConnectionsAttention()
    return line ? <ConnectionsAttentionLink line={line} /> : null
  }
  const show = (apps: AppConnections[]) => {
    page.data = { apps, needsAttention: apps.filter((a) => a.needsAttention).length, truncated: false }
    const html = (el: ReactElement) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>)
    return { header: html(<Header />), view: html(<ConnectionsView />) }
  }

  it('leads when nothing else is wrong, and the header stays quiet', () => {
    const { header, view } = show([app({ fixAgent: unread })])
    expect(view).toContain('1 connection could not be read. Check again.')
    expect(view).not.toContain('Every app works.')
    expect(view).toContain('Not checked')
    expect(header).toBe('')
  })

  it('is still said beside a problem of another app', () => {
    const { header, view } = show([app({ projectId: 'p2', name: 'Beta', github: broken, needsAttention: true }), app({ fixAgent: unread })])
    expect(header).toContain('1 app needs attention')
    expect(view).toContain('1 app needs attention')
    expect(view).toContain('1 connection could not be read. Check again.')
  })

  it('is not said for one that was simply never checked, which is not a problem either', () => {
    const never = { state: 'unknown' as const, reason: 'Connected. Not checked yet.', fix: null }
    expect(unreadLine({ apps: [app({ sentry: never })] })).toBeNull()
    expect(appStateWord(visibleRows(app({ sentry: never })))).toEqual({ tone: 'warn', word: 'Not checked' })
    expect(appStateWord(visibleRows(app({ sentry: never, github: broken })))).toEqual({ tone: 'danger', word: '1 problem' })
    expect(appStateWord([])).toEqual({ tone: 'ok', word: 'Working' })
  })
})
