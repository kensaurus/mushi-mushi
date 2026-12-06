/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/VersionBadge.rnCatalogDefer.test.tsx
 * PURPOSE: Review finding 3 (PR #1288, round 2): the header Versions chip
 *          must not start the `@mushi-mushi/react-native` catalog lookup for
 *          a non-RN app while its popover is closed — nothing on screen
 *          needs it yet.
 *
 * OVERVIEW:
 * - Unlike `VersionBadge.headerAgreement.test.tsx`, this does NOT mock
 *   `usePublishedVersion` — it mocks the network layer underneath it
 *   (`apiFetch`) and lets the real hook run, so the deferral logic inside
 *   `VersionBadge` and `usePublishedVersion`'s `enabled` flag is actually
 *   exercised.
 * - Three cases: a non-RN app with the popover closed never starts the RN
 *   lookup; opening the popover (whose package list always shows the RN
 *   row, independent of the active app) starts it; an RN app starts it
 *   immediately, popover closed or not, because the header pill itself
 *   needs it.
 *
 * DEPENDENCIES:
 * - `VersionBadge` reads several Vite `define` build-time constants as bare
 *   globals (see `VersionBadge.headerAgreement.test.tsx`); seeded below.
 * - `../lib/supabase`'s `apiFetch` is mocked (same pattern as
 *   `publishedVersion.test.ts`) so no real network call is made and every
 *   call is observable.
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
import { VersionBadge } from './VersionBadge'

let root: Root | null = null
let container: HTMLDivElement

const whatsNew = {
  entries: [],
  hasUnread: false,
  unreadCount: 0,
  open: false,
  openPanel: () => {},
  closePanel: () => {},
  newest: '',
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  resetPublishedVersionCacheForTests()
  vi.mocked(apiFetch).mockReset()
  vi.mocked(apiFetch).mockResolvedValue({ ok: true, data: { latest: null } } as never)
})

afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
})

/** Every `package=` query value `apiFetch` was asked for so far. */
function fetchedPackages(): string[] {
  return vi.mocked(apiFetch).mock.calls.map(([path]) => {
    const match = /[?&]package=([^&]+)/.exec(String(path))
    return match ? decodeURIComponent(match[1]) : ''
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('header Versions chip defers the RN catalog lookup (review finding 3, PR #1288 round 2)', () => {
  it('does not fetch @mushi-mushi/react-native for a non-RN app while the popover is closed', async () => {
    act(() => {
      root!.render(createElement(VersionBadge, { whatsNew, projectSdk: null }))
    })
    await flush()

    expect(fetchedPackages()).toContain('@mushi-mushi/web')
    expect(fetchedPackages()).not.toContain('@mushi-mushi/react-native')
  })

  // 2026-12-06: the popover lists the headline packages plus the app's own SDK, so a non-RN app
  // never shows the RN line and never needs its catalog, popover open or not.
  it('does not fetch @mushi-mushi/react-native for a non-RN app, even with the popover open', async () => {
    act(() => {
      root!.render(createElement(VersionBadge, { whatsNew, projectSdk: null }))
    })
    await flush()
    expect(fetchedPackages()).not.toContain('@mushi-mushi/react-native')

    const button = container.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()

    expect(fetchedPackages()).not.toContain('@mushi-mushi/react-native')
  })

  it('fetches @mushi-mushi/react-native immediately for an RN app, popover closed', async () => {
    act(() => {
      root!.render(
        createElement(VersionBadge, {
          whatsNew,
          projectSdk: {
            packageName: '@mushi-mushi/react-native',
            observedVersion: '0.24.0',
            latestVersion: '0.26.1',
            status: 'outdated',
          },
        }),
      )
    })
    await flush()

    expect(fetchedPackages()).toContain('@mushi-mushi/react-native')
  })
})
