/**
 * @vitest-environment jsdom
 *
 * Header overlays are one primitive set (owner 2026-12-06): one plain surface with no box inside
 * it, no scroll inside it, mono only for code, popovers at most 360 px wide, Esc closes and focus
 * goes back to the trigger. lib/overlayRules.ts checks a rendered panel; each overlay has a case.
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

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { latest: null } })) }))

import { overlayProblems } from '../lib/overlayRules'
import { resetPublishedVersionCacheForTests } from '../lib/publishedVersion'
import { VersionBadge } from '../components/VersionBadge'

let root: Root | null = null
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  resetPublishedVersionCacheForTests()
})

afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
})

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el.firstElementChild as Element
}

describe('overlay rules checker', () => {
  it('flags a wide panel, a box inside it, a scroll inside it and mono outside code', () => {
    const panel = html(
      '<div class="w-[28rem]"><div class="rounded-md border p-2"><div class="max-h-40 overflow-y-auto"><span class="font-mono">1.0.0</span><code class="font-mono">x</code></div></div></div>',
    )
    expect(overlayProblems(panel)).toEqual([
      'panel: 448px wide (max 360)',
      'box inside the panel: div "1.0.0x"',
      'scroll inside the panel: div "1.0.0x"',
      'mono outside code: span "1.0.0"',
    ])
  })

  it('flags a control a thumb cannot hit on a phone (under 40 px), but not one inside a menu', () => {
    expect(overlayProblems(html('<div class="w-80"><a href="/x">Open</a><button class="min-h-9 max-sm:min-h-10">Ok</button><ul role="menu"><button>Hide</button></ul></div>'))).toEqual([
      'small tap target on a phone: a "Open"',
    ])
  })

  it('passes a plain panel; a one-side rule is a divider, a field keeps its outline', () => {
    expect(overlayProblems(html('<div class="w-[22.5rem]"><p class="border-t">Admin</p><input class="rounded-sm border max-sm:min-h-10" /></div>'))).toEqual([])
  })
})

describe('version popover', () => {
  // Async: the chip shows its version once the (mocked) catalog read answers (Screens check r8).
  async function openPopover(unreadCount = 0) {
    const whatsNew = { entries: [], hasUnread: unreadCount > 0, unreadCount, open: false, openPanel: vi.fn(), closePanel: () => {}, newest: '' }
    await act(async () => {
      root!.render(createElement(VersionBadge, { whatsNew, projectSdk: null }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const trigger = container.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement
    act(() => trigger.click())
    return { trigger, whatsNew, panel: container.querySelector('[role="dialog"]') as HTMLElement }
  }

  it('keeps the overlay rules', async () => {
    const { panel } = await openPopover()
    expect(overlayProblems(panel)).toEqual([])
  })

  it('leads with one summary line and says the unread count', async () => {
    const { panel, whatsNew } = await openPopover(3)
    expect(panel.querySelector('[data-testid="version-summary"]')?.textContent).toBe('Admin 0.1.794 · SDK 1.41.0 · Latest stable')
    const whatsNewLink = panel.querySelector('[data-testid="version-whats-new"]') as HTMLButtonElement
    expect(whatsNewLink.textContent).toBe("What's new · 3 unread →")
    act(() => whatsNewLink.click())
    expect(whatsNew.openPanel).toHaveBeenCalledTimes(1)
  })

  it('has no explanatory sentences: packages are a name/version list, pipelines one row of links', async () => {
    const { panel } = await openPopover()
    expect(panel.textContent).not.toMatch(/SDK = |Admin = |release line/)
    // The four most embedded packages, not all 23 (lead 2026-12-06); the rest are one link away.
    expect([...panel.querySelectorAll('[data-testid="version-packages"] dt')].map((d) => d.textContent)).toEqual(['core', 'web', 'react', 'cli'])
    expect(panel.querySelector('[data-testid="version-all-packages"]')?.getAttribute('href')).toBe('https://www.npmjs.com/org/mushi-mushi')
    expect(panel.textContent).not.toContain('server')
    // Pipelines read as links: the link colour, not plain text.
    for (const a of panel.querySelectorAll('[data-testid="version-pipelines"] a')) expect(a.className).toContain('text-accent-foreground')
    expect([...panel.querySelectorAll('[data-testid="version-pipelines"] a')].map((a) => a.textContent)).toEqual([
      'Admin CI/CD',
      'Edge Functions CI/CD',
      'SDK Release',
      'All releases',
    ])
  })

  it('closes on Esc and gives focus back to the chip', async () => {
    const { trigger } = await openPopover()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
