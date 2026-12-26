/**
 * @vitest-environment jsdom
 *
 * Editor agents → Summary opens on every editor key: from the day it was made to its last call, or
 * "Not used yet"; then prompts to ask. The line above says the one thing in the way (mcpLead).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real helpers import the built @mushi-mushi/mcp package; the panel only reads the prompt list.
vi.mock('../../lib/mcpPageHelpers', () => ({
  MCP_USE_CASES: Array.from({ length: 7 }, (_, i) => ({ title: `Use ${i}`, ask: `Question ${i}?`, calls: ['tool'] })),
  mcpToolCountLine: () => '',
}))
vi.mock('./McpEndpointReadout', () => ({ McpEndpointReadout: () => null }))

import { McpOverviewPanel } from './McpOverviewPanel'
import { McpSnapshotStrip } from './McpSnapshotStrip'
import { mcpLead } from './mcpLead'
import { connectedEditors, distinctCallPhrases, keyHealthLine } from './connectedEditors'
import { EMPTY_MCP_STATS, type McpKeyRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const key = (over: Partial<McpKeyRow>): McpKeyRow => ({
  id: 'k',
  key_prefix: 'mushi_ab',
  created_at: '2026-10-01T00:00:00Z',
  is_active: true,
  revoked: false,
  scopes: ['mcp:read'],
  label: null,
  last_seen_at: null,
  ...over,
})

const KEYS = [
  key({ id: 'a', label: 'Cursor', scopes: ['mcp:read', 'mcp:write'], last_seen_at: '2026-10-26T10:00:00Z' }),
  key({ id: 'b', label: 'Claude Code', last_seen_at: '2026-10-27T01:00:00Z' }),
  key({ id: 'c', label: 'SDK', scopes: ['report:write'], last_seen_at: '2026-10-27T02:00:00Z' }),
  key({ id: 'd', label: 'Never used' }),
  key({ id: 'e', label: 'Revoked', revoked: true, last_seen_at: '2026-10-27T03:00:00Z' }),
]

describe('connectedEditors', () => {
  // A key made and never used is an answer to "is my editor connected?", so it is listed, last.
  it('lists live editor keys, newest call first and unused ones last, never an SDK key', () => {
    expect(connectedEditors(KEYS).map((e) => [e.name, e.canWrite])).toEqual([
      ['Claude Code', false],
      ['Cursor', true],
      ['Never used', false],
    ])
  })

  it('adds the key prefix when several editors share a label', () => {
    const rows = connectedEditors([
      key({ id: '1', key_prefix: 'mushi_aaa111', label: 'cli-login', scopes: ['mcp:read', 'mcp:write'], last_seen_at: '2026-10-20T10:00:00Z' }),
      key({ id: '2', key_prefix: 'mushi_bbb222', label: 'cli-login', scopes: ['mcp:read', 'mcp:write'], last_seen_at: '2026-10-26T10:00:00Z' }),
      key({ id: '3', key_prefix: 'mushi_ccc333', label: 'Cursor', scopes: ['mcp:read'], last_seen_at: '2026-10-27T10:00:00Z' }),
    ])
    expect(rows.map((e) => e.name)).toEqual(['Cursor', 'cli-login · mushi_bbb222', 'cli-login · mushi_aaa111'])
  })
})

describe('distinctCallPhrases', () => {
  it('adds a calendar stamp only when the relative phrase is shared', () => {
    const isos = ['2026-10-20T10:00:00Z', '2026-10-26T11:30:00Z', '2026-11-02T08:00:00Z']
    expect(distinctCallPhrases(isos, () => 'last week', (iso) => iso.slice(0, 10))).toEqual([
      'last week · 2026-10-20',
      'last week · 2026-10-26',
      'last week · 2026-11-02',
    ])
    expect(distinctCallPhrases(isos, (iso) => iso, () => 'stamp')).toEqual(isos)
  })
})

describe('keyHealthLine', () => {
  it('says the key mix in one sentence', () => {
    expect(
      keyHealthLine({ activeKeyCount: 8, mcpReadKeyCount: 5, mcpWriteKeyCount: 3, reportOnlyKeyCount: 3 }),
    ).toBe("8 keys: 5 for editors (3 of them can also start fixes), 3 only send bug reports from your app.")
    expect(keyHealthLine({ activeKeyCount: 1, mcpReadKeyCount: 0, mcpWriteKeyCount: 0, reportOnlyKeyCount: 1 })).toContain('1 only sends bug reports from your app.')
    expect(keyHealthLine({ activeKeyCount: 0, mcpReadKeyCount: 0, mcpWriteKeyCount: 0, reportOnlyKeyCount: 0 })).toMatch(/^No keys yet/)
  })
})

describe('McpOverviewPanel', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const render = (keys: McpKeyRow[] | null) =>
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(McpOverviewPanel, {
            stats: { ...EMPTY_MCP_STATS, activeKeyCount: 5, mcpReadKeyCount: 3, mcpWriteKeyCount: 1, reportOnlyKeyCount: 1 },
            keys,
            onOpenExamples: () => {},
          }),
        ),
      )
    })

  it('names each cli-login key and a distinct last call when the relative time matches', () => {
    render([
      key({ id: '1', key_prefix: 'mushi_aaa111', label: 'cli-login', scopes: ['mcp:read', 'mcp:write'], last_seen_at: '2026-10-20T10:00:00Z' }),
      key({ id: '2', key_prefix: 'mushi_bbb222', label: 'cli-login', scopes: ['mcp:read', 'mcp:write'], last_seen_at: '2026-10-26T11:30:00Z' }),
    ])
    const editors = Array.from(host.querySelectorAll('[data-testid="mcp-connected-editors"] li')).map((li) => li.textContent ?? '')
    expect(editors).toHaveLength(2)
    expect(editors.some((text) => text.includes('mushi_aaa111'))).toBe(true)
    expect(editors.some((text) => text.includes('mushi_bbb222'))).toBe(true)
    const calls = editors.map((text) => text.slice(text.indexOf('Reads and fixes')))
    expect(new Set(calls).size).toBe(2)
    expect(editors.every((text) => text.includes('Reads and fixes'))).toBe(true)
  })

  it('does not count a days-old call as an editor that is connected', () => {
    const now = Date.now()
    act(() => {
      root.render(
        createElement(MemoryRouter, null, createElement(McpSnapshotStrip, {
          stats: {
            ...EMPTY_MCP_STATS,
            hasAnyProject: true,
            activeKeyCount: 2,
            mcpReadKeyCount: 2,
            connectedKeyCount: 2,
            lastSeenAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
            daysSinceLastSeen: 10,
            topPriority: 'healthy',
            topPriorityLabel: '2 editors connected. 12 tools on by default, 20 more if you ask.',
          },
          statsFetchedAt: new Date(now).toISOString(),
        })),
      )
    })
    const text = host.textContent ?? ''
    expect(text).not.toMatch(/editors connected/i)
    expect(text).toMatch(/last 7 days|Last call/i)
  })

  it.each([[0, null], [2, '2 keys not used yet']])('with %i unused keys the status line says: %s', (unused, words) => {
    act(() => {
      root.render(
        createElement(MemoryRouter, null, createElement(McpSnapshotStrip, {
          stats: { ...EMPTY_MCP_STATS, hasAnyProject: true, projectId: 'app-1', activeKeyCount: 3, connectedKeyCount: 1, neverConnectedCount: unused, lastSeenAt: new Date().toISOString() },
          statsFetchedAt: null,
        })),
      )
    })
    const line = host.querySelector('[data-testid="page-status-sentence"]')!
    const link = line.querySelector('a')
    expect(link?.textContent ?? null).toBe(words)
    // The app's own key list, open: the place where a key nobody uses can be revoked.
    if (words) expect(link!.getAttribute('href')).toBe('/projects?tab=list#keys-app-1')
    expect(line.textContent).toBe(`1 editor connected, last call now${words ? `; ${words}` : ''}.`)
  })

  const list = () => host.querySelector('[data-testid="mcp-connected-editors"]')!

  it('marks an editor as connected only when it called in the last 7 days', () => {
    const now = Date.now()
    const day = 24 * 60 * 60 * 1000
    render([
      key({ id: 'fresh', label: 'LiveCursor', last_seen_at: new Date(now - day / 24).toISOString() }),
      key({ id: 'days', label: 'StaleCursor', last_seen_at: new Date(now - 10 * day).toISOString() }),
    ])
    expect([...list().querySelectorAll('li')].map((li) => li.querySelector('svg[data-tone]')?.getAttribute('data-tone'))).toEqual(['ok', 'off'])
  })

  it('draws each key from the day it was made to its last call, and nothing for one not used', () => {
    render([
      key({ id: 'a', label: 'Cursor', created_at: '2026-10-01T00:00:00Z', last_seen_at: '2026-10-26T10:00:00Z' }),
      key({ id: 'd', label: 'Never used' }),
    ])
    const [used, unused] = [...list().querySelectorAll('li')]
    expect(used!.querySelector('[data-testid="span-bar"]')?.getAttribute('aria-label')).toMatch(/^Cursor: made .+, last call /)
    expect(unused!.querySelector('[data-testid="span-bar"]')).toBeNull()
    expect(unused!.textContent).toContain('Not used yet')
  })

  it('puts the editors first with the key count under them, then prompts to copy', () => {
    render(KEYS)
    const editors = [...list().querySelectorAll('li')].map((li) => li.textContent)
    expect(editors[0]).toContain('Claude Code')
    // Three on Summary; the Examples tab has them all (round-3 review 2026-11-19).
    expect(host.querySelectorAll('[aria-label="Example prompts"] li')).toHaveLength(3)
    expect(host.querySelector('[data-testid="mcp-key-health"]')!.textContent).toContain('5 keys: 3 for editors')
  })

  it('shows ten keys and then the rest on request', () => {
    render(Array.from({ length: 14 }, (_, i) => key({ id: `k${i}`, label: `Editor ${i}` })))
    expect(list().querySelectorAll('li')).toHaveLength(10)
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all 14')!.click())
    expect(list().querySelectorAll('li')).toHaveLength(14)
  })

  it('without an editor key it leaves the answer to the line above', () => {
    render([key({ id: 'x', scopes: ['report:write'] })])
    expect(host.querySelector('[data-testid="mcp-connected-editors"]')).toBeNull()
  })
})

describe('mcpLead', () => {
  const lead = (stats: object, rest: object = {}) => mcpLead({ stats: { ...EMPTY_MCP_STATS, hasAnyProject: true, projectId: 'p1', ...stats }, ...rest })

  it('says a wrong address once, before anything else', () => {
    expect(lead({ endpointMismatch: true, connectedKeyCount: 2, lastSeenEndpointHost: 'old.test', expectedEndpointHost: 'new.test' })).toMatchObject({ tone: 'warn', next: { to: 'setup' } })
  })

  // Round-2 review (2026-11-18): "Mint MCP key" while cursor-mcp-org already reached every project.
  it('with an account key that reaches the app, offers the block, not another key', () => {
    const l = lead({ reportOnlyKeyCount: 4 }, { accountKey: { label: 'cursor-mcp-org' } })
    expect(l.sentence).toContain('Your account key cursor-mcp-org reaches this app.')
    expect(l.next).toEqual({ label: 'Copy the block', to: 'setup' })
  })

  it('a key that only sends bug reports is not a fault, and Connect in the bar is the step', () => {
    expect(lead({ reportOnlyKeyCount: 1 })).toMatchObject({ tone: 'neutral', next: null })
    // The server makes an app's keys for an owner or admin only.
    expect(lead({ reportOnlyKeyCount: 1 }, { mayMakeKey: false }).next).toEqual({ label: 'Use an account key', to: 'account-key' })
  })
})
