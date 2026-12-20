/**
 * @vitest-environment jsdom
 *
 * The Connections header and Home's attention link read needsAttention from
 * GET /v1/admin/connections. An app with an active Cursor key leaves both quiet.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  data: null as null | { apps: unknown[]; needsAttention: number; truncated: boolean },
}))

vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: state.data, loading: false, error: null, reload: () => {}, isValidating: false }),
}))
vi.mock('../../lib/useRecheckOnFocus', () => ({ useRecheckOnFocus: () => {} }))

import { ConnectionsAttentionLink, ConnectionsView } from './ConnectionsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia
}

const healthy = {
  needsAttention: 0,
  truncated: false,
  apps: [{
    projectId: 'aaaaaaaa-0000-4000-8000-000000000000',
    name: 'Alpha',
    canManage: true,
    repo: 'acme/app',
    github: { state: 'ok', reason: 'Fine.', fix: null },
    sentry: { state: 'off', reason: 'Not connected.', fix: null },
    fixAgent: { state: 'ok', reason: 'Cursor can fix bugs.', fix: null },
    screens: { state: 'off', reason: 'Not set up.', fix: null },
    needsAttention: false,
  }],
}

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

describe('the Connections header from the route answer', () => {
  it('an active Cursor key leaves Connections and Home with nothing to attend', async () => {
    state.data = healthy
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ConnectionsView), createElement(ConnectionsAttentionLink)))
    })
    expect(host.textContent).toContain('Every app works.')
    expect(host.querySelector('[data-testid="home-connections-attention"]')).toBeNull()
  })

  it('one app that needs attention is the header sentence from that same count', async () => {
    state.data = { ...healthy, needsAttention: 1, apps: [{ ...healthy.apps[0]!, needsAttention: true, fixAgent: { state: 'problem', reason: 'No Cursor key.', fix: null } }] }
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ConnectionsView), createElement(ConnectionsAttentionLink)))
    })
    expect(host.textContent).toContain('1 app needs attention')
    expect(host.querySelector('[data-testid="home-connections-attention"]')!.textContent).toContain('1 app needs attention')
  })
})
