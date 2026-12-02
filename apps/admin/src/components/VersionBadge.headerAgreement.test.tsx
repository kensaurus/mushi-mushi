/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/VersionBadge.headerAgreement.test.tsx
 * PURPOSE: Review finding 3 (PR #1288): the header "Versions" chip
 *          (VersionBadge) and the app switcher's per-app SDK chip
 *          (ProjectSnapshotMeta → SdkVersionBadge) must agree on whether a
 *          React Native app needs an upgrade, and to which version.
 *
 * OVERVIEW:
 * - `sdkVersionCompare.test.ts` only exercises `versionChipModel` in
 *   isolation. A test that stops there would still pass if Layout stopped
 *   passing the active app's SDK snapshot into `VersionBadge`, or passed
 *   fields read from the wrong app — the two header surfaces would then
 *   silently disagree again (the original bug report).
 * - This renders both real surfaces — `VersionBadge` and
 *   `ProjectSnapshotMeta` (which renders `SdkVersionBadge`, the switcher's
 *   per-row chip) — from one shared `ProjectSnapshot`, mapped into
 *   `VersionBadge`'s `projectSdk` prop the same way `Layout.tsx` does, and
 *   checks they land on the same verdict.
 *
 * DEPENDENCIES:
 * - `VersionBadge` reads several Vite `define` build-time constants
 *   (apps/admin/vite.config.ts) as bare globals. Vitest's own config does
 *   not share that `define` map, so they are seeded on `globalThis` below,
 *   before the module is imported.
 * - `usePublishedVersion` is mocked to avoid a real `/v1/sdk/latest-version`
 *   network call; it returns the build-constant fallback synchronously.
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
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSnapshot } from '../lib/projectSnapshotTypes'

vi.mock('../lib/publishedVersion', () => ({
  usePublishedVersion: (_pkg: string, fallback: string) => fallback,
}))

import { VersionBadge } from './VersionBadge'
import { ProjectSnapshotMeta } from './ProjectSnapshotMeta'

let root: Root | null = null
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
})

const whatsNew = {
  entries: [],
  hasUnread: false,
  open: false,
  openPanel: () => {},
  closePanel: () => {},
  // Matches useWhatsNew()'s inferred type (`entries[0]?.date ?? null`
  // collapses to plain `string` here because `entries` is a sized array
  // literal, not `(ChangelogEntry | undefined)[]`); unused since
  // `hasUnread` is false in every case this fixture covers.
  newest: '',
}

function rnSnapshot(overrides: Partial<ProjectSnapshot>): ProjectSnapshot {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'yen-yen',
    slug: 'yen-yen',
    last_report_at: null,
    pdca_bottleneck: null,
    pdca_bottleneck_label: null,
    sdk_package: '@mushi-mushi/react-native',
    sdk_version: '0.24.0',
    sdk_latest_version: '0.26.1',
    sdk_status: 'outdated',
    open_critical: 0,
    ...overrides,
  }
}

/** Renders both header surfaces exactly as Layout.tsx wires VersionBadge. */
function renderHeader(snapshot: ProjectSnapshot): HTMLElement {
  act(() => {
    root!.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          'div',
          null,
          createElement(VersionBadge, {
            whatsNew,
            projectSdk: {
              packageName: snapshot.sdk_package,
              observedVersion: snapshot.sdk_version,
              latestVersion: snapshot.sdk_latest_version,
              status: snapshot.sdk_status,
            },
          }),
          createElement(ProjectSnapshotMeta, { snapshot, compact: true, linkless: true }),
        ),
      ),
    )
  })
  return container
}

describe('header Versions chip vs app switcher agreement', () => {
  it('both offer the same upgrade target for an outdated React Native app', () => {
    const el = renderHeader(rnSnapshot({ sdk_version: '0.24.0', sdk_latest_version: '0.26.1', sdk_status: 'outdated' }))

    const chipButton = el.querySelector('button[aria-haspopup="dialog"]')
    expect(chipButton).not.toBeNull()
    expect(chipButton!.getAttribute('aria-label')).toContain('@mushi-mushi/react-native update 0.26.1')

    const switcherChip = el.querySelector('[aria-label="SDK upgrade available to v0.26.1"]')
    expect(switcherChip).not.toBeNull()
  })

  it('neither the chip nor the switcher offers an upgrade for a current React Native app', () => {
    const el = renderHeader(rnSnapshot({ sdk_version: '0.26.1', sdk_latest_version: '0.26.1', sdk_status: 'up-to-date' }))

    const chipButton = el.querySelector('button[aria-haspopup="dialog"]')
    expect(chipButton).not.toBeNull()
    expect(chipButton!.getAttribute('aria-label')).toContain('@mushi-mushi/react-native latest 0.26.1')
    expect(chipButton!.getAttribute('aria-label')).not.toContain('update')

    expect(el.querySelector('[aria-label^="SDK upgrade available"]')).toBeNull()
  })
})

describe('header Versions chip tooltip/accessible name for non-upgrade states', () => {
  it('announces a deprecated app as deprecated, not latest (review finding 1, PR #1288)', () => {
    const el = renderHeader(rnSnapshot({ sdk_version: '0.20.0', sdk_latest_version: '0.26.1', sdk_status: 'deprecated' }))
    const chipButton = el.querySelector('button[aria-haspopup="dialog"]')!
    expect(chipButton.getAttribute('aria-label')).toContain('@mushi-mushi/react-native deprecated 0.20.0')
    expect(chipButton.getAttribute('aria-label')).not.toContain('latest')
    expect(chipButton.getAttribute('title')).toContain('is deprecated for this app')
    expect(chipButton.getAttribute('title')).not.toContain('is the latest for this app')
  })

  it('announces a catalog-ahead app as installed, not latest (review finding 1, PR #1288)', () => {
    const el = renderHeader(rnSnapshot({ sdk_version: '0.27.0', sdk_latest_version: '0.26.1', sdk_status: 'outdated' }))
    const chipButton = el.querySelector('button[aria-haspopup="dialog"]')!
    expect(chipButton.getAttribute('aria-label')).toContain('@mushi-mushi/react-native installed 0.27.0')
    expect(chipButton.getAttribute('aria-label')).not.toContain('latest')
    expect(chipButton.getAttribute('title')).toContain('is installed, ahead of the published catalog')
    expect(chipButton.getAttribute('title')).not.toContain('is the latest for this app')
  })
})
