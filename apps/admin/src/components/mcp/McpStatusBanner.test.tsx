/**
 * @vitest-environment jsdom
 *
 * SDK-only keys are normal (they send bug reports), so the banner is a plain
 * ○ line, not a coloured problem banner.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { McpStatusBanner } from './McpStatusBanner'
import { EMPTY_MCP_STATS } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('McpStatusBanner', () => {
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

  it('shows SDK-only keys as a neutral line with a ○ mark', () => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(McpStatusBanner, {
            stats: { ...EMPTY_MCP_STATS, hasAnyProject: true, topPriority: 'report_only_keys', reportOnlyKeyCount: 4, projectId: 'p1' },
          }),
        ),
      )
    })
    const line = host.querySelector('[data-testid="mcp-sdk-keys-line"]')!
    expect(line.textContent).toContain('4 SDK keys send bug reports.')
    expect(line.querySelector('svg[data-tone="off"]')).not.toBeNull()
    expect(line.className).not.toMatch(/danger|brand|border/)
    expect(line.querySelector('p')!.outerHTML).not.toMatch(/danger|brand/)
  })

  it('an editor key nobody used yet is information; an editor on another server is a warning', () => {
    const tone = (topPriority: 'never_connected' | 'endpoint_mismatch') => {
      act(() => root.render(createElement(MemoryRouter, null, createElement(McpStatusBanner, { stats: { ...EMPTY_MCP_STATS, hasAnyProject: true, topPriority, neverConnectedCount: 1, projectId: 'p1' } }))))
      return host.querySelector('[data-tone]')!.getAttribute('data-tone')
    }
    expect(tone('never_connected')).toBe('info')
    expect(tone('endpoint_mismatch')).toBe('warn')
  })

  // The server makes an app's keys for an owner or admin only.
  it.each(['report_only_keys', 'no_mcp_key'] as const)('sends a member to their own account key (%s)', (topPriority) => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(McpStatusBanner, { stats: { ...EMPTY_MCP_STATS, hasAnyProject: true, topPriority, projectId: 'p1' }, mayMakeKey: false }),
        ),
      )
    })
    const links = [...host.querySelectorAll('a')]
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['Use an account key', '/mcp?tab=setup#mcp-account-key']])
  })
})
