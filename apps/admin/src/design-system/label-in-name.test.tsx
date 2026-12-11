/**
 * @vitest-environment jsdom
 *
 * Label in Name (WCAG 2.5.3) on the console chrome that is on every page. Screens' axe scan of
 * 2026-12-10 (run 20261210-063248-n62a) found one serious `label-content-name-mismatch` on all 24
 * pages it reviewed: the team chip showed "Personal workspace · Free" and was named
 * "Team: Personal workspace — switch team". lib/labelInName.ts checks a rendered piece: a control
 * with an aria-label must be named starting with the words it shows.
 */

Object.assign(globalThis, {
  __APP_VERSION__: '0.1.794',
  __SDK_WEB_VERSION__: '1.41.0',
  __SDK_RN_VERSION__: '0.26.1',
  __BUILD_SHA__: 'abc1234',
  __BUILD_DATE__: '2026-12-06',
  __BUILD_TIME__: '2026-12-06T00:00:00Z',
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

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { User } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { TEAM } = vi.hoisted(() => ({
  TEAM: { id: '9f0c2a52-4f5e-4b8e-9d6a-2a3b4c5d6e7f', slug: 'personal', name: 'Personal workspace', plan_id: 'free_cloud', role: 'owner' as const },
}))

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { latest: null } })), invalidateApiCache: vi.fn() }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path === '/v1/org' ? { organizations: [TEAM] } : null,
    loading: false,
    error: null,
    isValidating: false,
    reload: () => {},
  }),
}))
vi.mock('../lib/useCreateOrganization', () => ({ useCreateOrganization: () => ({ create: vi.fn(), creating: false, error: null }) }))
vi.mock('../lib/accountSessions', () => ({
  useAccounts: () => ({ accounts: [], activeUserId: 'u1' }),
  addAccount: vi.fn(),
  switchToAccount: vi.fn(),
  removeAccount: vi.fn(),
  clearAllAccounts: vi.fn(),
}))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ signInWithGoogle: async () => ({}), signInWithGitHub: async () => ({}) }) }))
vi.mock('../components/PlanBadge', () => ({ PlanBadge: () => null }))

import { labelInNameProblems, nameWords, readableText } from '../lib/labelInName'
import { resetPublishedVersionCacheForTests } from '../lib/publishedVersion'
import { VersionBadge } from '../components/VersionBadge'
import { OrgSwitcher, orgPillLabel } from '../components/OrgSwitcher'
import { SidebarUserCard } from '../components/SidebarUserCard'
import { HeaderContextChip, headerChipName } from '../components/ui/chrome'

let root: Root | null = null
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  resetPublishedVersionCacheForTests()
})

afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  document.body.innerHTML = ''
  root = null
})

function render(node: ReactNode) {
  act(() => root!.render(createElement(MemoryRouter, null, node)))
}

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el
}

describe('label-in-name checker', () => {
  it('flags the team chip as Screens found it: a name that leads with "Team:" and drops the plan', () => {
    const chip = html('<button class="inline-flex" aria-label="Team: Personal workspace — switch team"><span>Personal workspace</span><span>Free</span></button>')
    expect(labelInNameProblems(chip)).toEqual([
      'button shows "Personal workspace Free" but is named "Team: Personal workspace — switch team"',
    ])
  })

  it('passes a name that starts with the shown words, ignoring case, punctuation and aria-hidden parts', () => {
    const ok = html('<a href="/x" aria-label="Latest stable 1.45.0, Admin 0.1.794. Versions"><span aria-hidden="true">Stable</span> Latest stable <span>1.45.0</span> <svg><title>chevron</title></svg>Admin 0.1.794</a>')
    expect(readableText(ok.firstElementChild!)).toBe('Latest stable 1.45.0 Admin 0.1.794')
    expect(labelInNameProblems(ok)).toEqual([])
  })

  it('leaves icon-only controls and controls without an aria-label alone', () => {
    expect(labelInNameProblems(html('<button aria-label="Activity, 50 unread"><svg></svg></button><button>Save</button>'))).toEqual([])
    expect(nameWords('  Personal workspace, Free — switch team ')).toBe('personal workspace free switch team')
  })
})

describe('header chrome on every page', () => {
  it('names a header chip with its shown words first, badge included', () => {
    expect(headerChipName(['Personal workspace', 'Free'], 'switch team')).toBe('Personal workspace, Free — switch team')
    expect(headerChipName(['glot.it', null, ''], 'switch app')).toBe('glot.it — switch app')
    render(createElement(HeaderContextChip, { label: 'Personal workspace', badge: 'Studio · free', 'aria-label': headerChipName(['Personal workspace', 'Studio · free'], 'switch team') }))
    expect(labelInNameProblems(container)).toEqual([])
  })

  it('the team switcher chip', () => {
    render(createElement(OrgSwitcher))
    const chip = container.querySelector('button[aria-haspopup="listbox"]')
    expect(chip?.getAttribute('aria-label')).toBe(`Personal workspace, ${orgPillLabel(TEAM)} — switch team`)
    expect(labelInNameProblems(container)).toEqual([])
  })

  it('the versions chip, with and without unread notes, and its open popover', async () => {
    for (const unread of [0, 2]) {
      const whatsNew = { entries: [], hasUnread: unread > 0, unreadCount: unread, open: false, openPanel: vi.fn(), closePanel: () => {}, newest: '' }
      render(createElement(VersionBadge, { whatsNew, projectSdk: null }))
      // The chip shows no version until the catalog read answers (Screens check r8); its loading
      // name passes too. The mocked read gives no version, so the chip then names the build's.
      expect(labelInNameProblems(container)).toEqual([])
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      const trigger = container.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement
      expect(trigger.getAttribute('aria-label')).toMatch(/^Latest stable 1\.41\.0, Admin 0\.1\.794\. /)
      expect(labelInNameProblems(container)).toEqual([])
      act(() => trigger.click())
      expect(labelInNameProblems(container)).toEqual([])
      act(() => trigger.click())
    }
  })

  it('the account card and its menu', () => {
    const user = { id: 'u1', email: 'owner@example.com', user_metadata: {}, app_metadata: { provider: 'github' } } as unknown as User
    render(createElement(SidebarUserCard, { user, signOut: vi.fn(), menuTop: createElement('p', null, 'Display') }))
    expect(labelInNameProblems(container)).toEqual([])
    const card = container.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
    expect(nameWords(card.getAttribute('aria-label') ?? '')).toMatch(/^owner example com/)
    act(() => card.click())
    expect(labelInNameProblems(document.body)).toEqual([])
  })
})
