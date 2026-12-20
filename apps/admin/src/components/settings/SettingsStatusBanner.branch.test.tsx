/**
 * @vitest-environment jsdom
 *
 * One alert at the top of a Settings tab, about that tab only (ADR 0147; lead, 2026-12-18): "1 key needs
 * your attention" on General repeated the AI keys tab's count and its alert. The saved fix-branch pattern
 * error sat halfway down General and leads there (fresh-eyes 2026-11-18). What another tab needs is the
 * count beside its name.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsStatusBanner, settingsTabCounts } from './SettingsStatusBanner'
import type { KeySummary } from './keyStatus'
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

const summary = (over: Partial<KeySummary> = {}): KeySummary => ({ working: 1, attention: 0, replaced: 0, expiring: 0, checking: 0, off: 0, duplicate: 0, total: 1, ...over })
const STATS = { ...EMPTY_SETTINGS_STATS, projectId: 'p1', sdkConfigEnabled: true }

describe('settingsTabCounts', () => {
  it('counts every key row that asks for something, from the key list and not the server counts', () => {
    // Round-3 review 2026-11-19: not working, replaced and saved twice each carry an action.
    expect(settingsTabCounts(STATS, summary({ attention: 1, replaced: 1, duplicate: 1 }))).toEqual({ byok: 3 })
    expect(settingsTabCounts({ ...STATS, byokKeysFailing: 1 }, summary())).toEqual({})
  })

  it('falls back to the server counts when the key list could not be read', () => {
    expect(settingsTabCounts({ ...STATS, byokKeysFailing: 2, byokKeysUntested: 1 }, null)).toEqual({ byok: 3 })
  })

  it('points at the tab that can fix it: the widget, the branch pattern, a Slack that cannot post', () => {
    expect(settingsTabCounts({ ...STATS, sdkConfigEnabled: false }, summary())).toEqual({ sdk: 1 })
    expect(settingsTabCounts({ ...STATS, slackConfigured: true, slackCanPost: false }, summary(), true)).toEqual({ general: 2 })
    expect(settingsTabCounts({ ...STATS, slackConfigured: true, slackCanPost: true }, summary())).toEqual({})
  })
})

describe('SettingsStatusBanner', () => {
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
      root.render(createElement(MemoryRouter, null, createElement(SettingsStatusBanner, { stats: STATS, tab: 'general', ...props })))
    })

  it('leads General with a refused branch pattern and its button', () => {
    const onFixBranch = vi.fn()
    render({ branchPatternInvalid: true, onFixBranch, stats: { ...STATS, slackConfigured: true, slackCanPost: false } })
    expect(host.textContent).toContain('Fix branch pattern no longer allowed')
    expect(host.textContent).not.toContain('Slack alerts')
    act(() => (host.querySelector('[data-testid="settings-banner-fix-branch"]') as HTMLButtonElement).click())
    expect(onFixBranch).toHaveBeenCalled()
  })

  it('says a saved Slack setting cannot post', () => {
    render({ stats: { ...STATS, slackConfigured: true, slackCanPost: false } })
    expect(host.textContent).toContain('Slack alerts cannot be sent yet')
  })

  it('never shows a notice about another tab', () => {
    const stats = { ...STATS, sdkConfigEnabled: false, byokKeysFailing: 2 }
    for (const tab of ['general', 'byok', 'tools', 'voice', 'security', 'display'] as const) {
      render({ stats, tab })
      expect(host.textContent, tab).toBe('')
    }
    render({ stats, tab: 'sdk' })
    expect(host.textContent).toContain('The bug widget is off')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/connect#connect-sdk')
  })
})
