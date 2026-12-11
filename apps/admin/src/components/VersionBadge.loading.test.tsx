/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/VersionBadge.loading.test.tsx
 * PURPOSE: The header SDK chip shows no version until the catalog answers. It showed the build-time
 *          version (1.46.0, a prerelease during the npm soak) and then flipped to the catalog's
 *          1.45.0: a value shown before it was read (Screens check r8, run b8b5a817, /projects:
 *          "The displayed latest SDK version changes from 1.46.0 to 1.45.0 during load").
 *          The real usePublishedVersion runs; only apiFetch is mocked.
 */

Object.assign(globalThis, {
  __APP_VERSION__: '0.1.0',
  __SDK_WEB_VERSION__: '1.40.0',
  __SDK_RN_VERSION__: '0.26.1',
  __BUILD_SHA__: 'abc1234',
  __BUILD_DATE__: '2026-12-01',
  __BUILD_TIME__: '2026-12-01T00:00:00Z',
  __SDK_CORE_VERSION__: '1.0.0',
  __SDK_REACT_VERSION__: '1.0.0',
  __SDK_VUE_VERSION__: '1.0.0',
  __SDK_SVELTE_VERSION__: '1.0.0',
  __SDK_ANGULAR_VERSION__: '1.0.0',
  __SDK_CLI_VERSION__: '1.0.0',
  __SDK_MCP_VERSION__: '1.0.0',
  __SDK_NODE_VERSION__: '1.0.0',
  __SDK_CAPACITOR_VERSION__: '1.0.0',
  __SDK_PLUGIN_SDK_VERSION__: '1.0.0',
  __SDK_PLUGIN_JIRA_VERSION__: '1.0.0',
  __SDK_PLUGIN_LINEAR_VERSION__: '1.0.0',
  __SDK_PLUGIN_PAGERDUTY_VERSION__: '1.0.0',
  __SDK_PLUGIN_SENTRY_VERSION__: '1.0.0',
  __SDK_PLUGIN_SLACK_VERSION__: '1.0.0',
  __SDK_PLUGIN_ZAPIER_VERSION__: '1.0.0',
  __SDK_ADAPTERS_VERSION__: '1.0.0',
  __SDK_WASM_VERSION__: '1.0.0',
  __CREATE_MUSHI_VERSION__: '1.0.0',
  __LAUNCHER_VERSION__: '1.0.0',
  __SERVER_VERSION__: '1.0.0',
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn() }))

import { apiFetch } from '../lib/supabase'
import { resetPublishedVersionCacheForTests } from '../lib/publishedVersion'
import { chipVersionPending } from '../lib/sdkVersionCompare'
import { labelInNameProblems } from '../lib/labelInName'
import { VersionBadge } from './VersionBadge'

const BUILD_CONSTANT = '1.40.0'
const whatsNew = { entries: [], hasUnread: false, unreadCount: 0, open: false, openPanel: () => {}, closePanel: () => {}, newest: '' }

let root: Root | null = null
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  resetPublishedVersionCacheForTests()
  vi.mocked(apiFetch).mockReset()
})

afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
})

const chipButton = () => container.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function renderChip() {
  act(() => {
    root!.render(createElement(VersionBadge, { whatsNew, projectSdk: null }))
  })
}

describe('header SDK chip while the catalog is read', () => {
  it('shows no version, never the build-time one, until the catalog answers; then its answer', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(apiFetch).mockImplementation(() => new Promise((r) => { answer = r }) as never)
    renderChip()
    await flush()
    const btn = chipButton()
    expect(btn.getAttribute('data-sdk-version')).toBe('loading')
    expect(btn.getAttribute('aria-busy')).toBe('true')
    expect(btn.textContent).toContain('…')
    expect(btn.textContent).not.toContain(BUILD_CONSTANT)
    expect(btn.getAttribute('aria-label')).toContain('SDK version loading')
    expect(btn.getAttribute('aria-label')).not.toContain(BUILD_CONSTANT)
    expect(labelInNameProblems(container)).toEqual([])
    // The popover's summary line says the same: no number yet.
    act(() => btn.click())
    expect(container.querySelector('[data-testid="version-summary"]')!.textContent).toContain('SDK …')
    expect(container.querySelector('[role="dialog"]')!.textContent).not.toContain(BUILD_CONSTANT)
    act(() => chipButton().click())

    await act(async () => answer({ ok: true, data: { latest: '1.39.0' } }))
    await flush()
    expect(chipButton().getAttribute('data-sdk-version')).toBe('1.39.0')
    expect(chipButton().getAttribute('aria-busy')).toBeNull()
    expect(chipButton().textContent).toContain('1.39.0')
    expect(chipButton().textContent).not.toContain(BUILD_CONSTANT)
  })

  it('a remount in the same session shows the answer at once, with no wait', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, data: { latest: '1.39.0' } } as never)
    renderChip()
    await flush()
    act(() => root!.unmount())
    root = createRoot(container)
    renderChip()
    expect(chipButton().getAttribute('data-sdk-version')).toBe('1.39.0')
  })

  it('falls back to the build-time version only once the read failed', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: false, error: { code: 'X', message: 'down' } } as never)
    renderChip()
    await flush()
    expect(chipButton().getAttribute('data-sdk-version')).toBe(BUILD_CONSTANT)
  })
})

describe('chipVersionPending', () => {
  it('a web or unknown app waits for the web catalog', () => {
    expect(chipVersionPending({ isRnApp: false, webVersion: null, rnVersion: null })).toBe(true)
    expect(chipVersionPending({ isRnApp: false, webVersion: '1.45.0', rnVersion: null })).toBe(false)
  })
  it('an RN app with its own installed version does not wait; without one it waits for the RN catalog', () => {
    expect(chipVersionPending({ isRnApp: true, observedVersion: '0.24.0', webVersion: null, rnVersion: null })).toBe(false)
    expect(chipVersionPending({ isRnApp: true, observedVersion: null, webVersion: '1.45.0', rnVersion: null })).toBe(true)
    expect(chipVersionPending({ isRnApp: true, observedVersion: null, webVersion: null, rnVersion: '0.26.1' })).toBe(false)
  })
})
