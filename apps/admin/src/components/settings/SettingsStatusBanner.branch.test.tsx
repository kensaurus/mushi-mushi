/**
 * @vitest-environment jsdom
 *
 * The saved fix-branch pattern error sat halfway down General. It now leads
 * with the key problems in the top banner (fresh-eyes 2026-11-18).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsStatusBanner } from './SettingsStatusBanner'
import { savedFixBranchInvalid } from './fixBranchField'
import { EMPTY_SETTINGS_STATS } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('savedFixBranchInvalid', () => {
  it('flags the old stored pattern, never the empty default', () => {
    expect(savedFixBranchInvalid('mushi/fix/{date}-{category}-{shortId}')).toBe(true)
    expect(savedFixBranchInvalid('')).toBe(false)
    expect(savedFixBranchInvalid(null)).toBe(false)
    expect(savedFixBranchInvalid('bugfix/MUSHI-{reportId}-{category}')).toBe(false)
  })
})

describe('SettingsStatusBanner branch pattern', () => {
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

  const render = (props: Partial<Parameters<typeof SettingsStatusBanner>[0]>) =>
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(SettingsStatusBanner, { stats: { ...EMPTY_SETTINGS_STATS, sdkConfigEnabled: true }, hasAnthropicKey: true, ...props }),
        ),
      )
    })

  it('sits next to the key problem in the same banner', () => {
    const onFixBranch = vi.fn()
    render({
      keySummary: { attention: 1, expiring: 0, checking: 0, working: 0, replaced: 0, off: 0, duplicate: 0, total: 1 },
      branchPatternInvalid: true,
      onFixBranch,
    })
    expect(host.textContent).toContain('1 key and the fix branch pattern need your attention')
    expect(host.querySelector('[data-testid="settings-banner-branch"]')?.textContent).toContain('fix branch pattern is no longer allowed')
    act(() => (host.querySelector('[data-testid="settings-banner-fix-branch"]') as HTMLButtonElement).click())
    expect(onFixBranch).toHaveBeenCalled()
  })

  it('counts every key row that asks for something, as the AI keys tab badge does (round-3 review 2026-11-19)', () => {
    render({
      keySummary: { attention: 1, expiring: 0, checking: 0, working: 3, replaced: 1, off: 0, duplicate: 1, total: 6 },
    })
    expect(host.textContent).toContain('3 keys need your attention')
    expect(host.textContent).toContain('1 not working, 2 to tidy up.')
  })

  // ADR 0147: an alert only when something needs the person. A copy to tidy up is said by its row and
  // counted on the AI keys tab (scorecard 2026-12-02: housekeeping is not a fault).
  it('only tidy-up left, or nothing at all: no alert', () => {
    render({ keySummary: { attention: 0, expiring: 0, checking: 0, working: 3, replaced: 1, off: 0, duplicate: 1, total: 5 }, onTab: () => {} })
    expect(host.textContent).toBe('')
    render({ keySummary: { attention: 0, expiring: 0, checking: 0, working: 1, replaced: 0, off: 0, duplicate: 0, total: 1 }, onTab: () => {} })
    expect(host.textContent).toBe('')
  })

  it('each tab shows only what it can fix: the widget on SDK & connection, nothing on the others', () => {
    const stats = { ...EMPTY_SETTINGS_STATS, sdkConfigEnabled: false }
    render({ stats, tab: 'sdk' })
    expect(host.textContent).toContain('The bug widget is off')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/connect#connect-sdk')
    for (const tab of ['byok', 'tools', 'voice', 'security', 'display'] as const) {
      render({ stats, tab })
      expect(host.textContent, tab).toBe('')
    }
  })

  it('rides under "The bug widget is off", which still leads', () => {
    render({ stats: { ...EMPTY_SETTINGS_STATS, sdkConfigEnabled: false }, branchPatternInvalid: true, onFixBranch: () => {} })
    expect(host.textContent).toContain('The bug widget is off')
    expect(host.querySelector('[data-testid="settings-banner-branch"]')).not.toBeNull()
  })

  it('leads the banner when nothing bigger is wrong', () => {
    render({ branchPatternInvalid: true, onFixBranch: () => {} })
    expect(host.textContent).toContain('Fix branch pattern no longer allowed')
  })
})
