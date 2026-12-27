/**
 * @vitest-environment jsdom
 */

/**
 * "Choose sidebar pages" (ADR 0148): which optional pages the sidebar lists, saved per account, and
 * how the old Labs pins carry over. State is reached the way the app reaches it, through
 * `useSidebarPages()` and `syncSidebarPagesFromAccount()`.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SidebarPages from './sidebarPages'

const KEY = 'mushi:sidebar-pages'
const LEGACY_KEY = 'mushi:labs'

const account = vi.hoisted(() => ({ updates: [] as Array<Record<string, unknown>> }))
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      updateUser: async ({ data }: { data: Record<string, unknown> }) => {
        account.updates.push(data)
        return { data: null, error: null }
      },
    },
  },
}))

type Mod = typeof SidebarPages
type Hook = ReturnType<Mod['useSidebarPages']>

let mod: Mod
let root: Root | null = null
let container: HTMLDivElement | null = null
let latest: Hook | null = null

function Probe() {
  latest = mod.useSidebarPages()
  return null
}

async function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(Probe))
  })
}

function stored(key = KEY): unknown {
  const raw = window.localStorage.getItem(key)
  return raw ? JSON.parse(raw) : null
}

/** Let the dynamic import inside pushToAccount settle. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  account.updates = []
  vi.resetModules()
  mod = await import('./sidebarPages')
  latest = null
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('defaults', () => {
  it('shows every optional page except Report by voice and Draft and review rounds', async () => {
    await mount()
    const hidden = mod.OPTIONAL_PAGES.filter((p) => !latest!.isShown(p.id)).map((p) => p.id)
    expect(hidden.sort()).toEqual(['improvement-runs', 'voice-reports'])
    expect([...mod.hiddenOptionalPaths({})].sort()).toEqual(['/iterate', '/voice'])
  })

  it('lists a page that is not optional, whatever the choices', () => {
    expect(mod.isOptionalPathShown('/reports', { 'bug-clusters': false })).toBe(true)
    expect(mod.isOptionalPathShown('/graph', { 'bug-clusters': false })).toBe(false)
  })
})

describe('a choice', () => {
  it('hides a page shown by default and keeps only that difference', async () => {
    await mount()
    await act(async () => latest!.setShown('bug-clusters', false))
    expect(latest!.isShown('bug-clusters')).toBe(false)
    expect(stored()).toEqual({ 'bug-clusters': false })
    await settle()
    expect(account.updates.at(-1)).toEqual({ mushi_sidebar_pages: { 'bug-clusters': false } })
  })

  it('forgets a choice switched back to the default', async () => {
    await mount()
    await act(async () => {
      latest!.setShown('voice-reports', true)
      latest!.setShown('bug-clusters', false)
      latest!.setShown('bug-clusters', true)
    })
    expect(stored()).toEqual({ 'voice-reports': true })
  })

  it('ignores ids that are not optional pages, stored or set', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ ghost: true, 'bug-clusters': 'no', 'code-map': false, research: true }))
    await mount()
    // 'research: true' is its default, so it is not a choice.
    expect(latest!.choices).toEqual({ 'code-map': false })
    await act(async () => latest!.setShown('sql-query', false))
    expect(latest!.choices).toEqual({ 'code-map': false })
  })
})

describe('the old Labs pins (mushi:labs) carry over once', () => {
  it('shows a pinned page that is hidden by default, hides nothing, and drops the old key', async () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(['voice-reports', 'research', 'sql-query', 'apps']))
    await mount()
    expect(latest!.isShown('voice-reports')).toBe(true)
    expect(mod.OPTIONAL_PAGES.filter((p) => !latest!.isShown(p.id)).map((p) => p.id)).toEqual(['improvement-runs'])
    expect(stored()).toEqual({ 'voice-reports': true })
    expect(stored(LEGACY_KEY)).toBeNull()
  })

  it('never reads the old key once the new one exists', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({}))
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(['voice-reports']))
    await mount()
    expect(latest!.isShown('voice-reports')).toBe(false)
  })
})

describe('syncSidebarPagesFromAccount', () => {
  it('migrates an account that has only the old list, and saves the new key once', async () => {
    await mount()
    await act(async () => mod.syncSidebarPagesFromAccount({ mushi_labs: ['voice-reports'] }))
    await settle()
    expect(latest!.isShown('voice-reports')).toBe(true)
    expect(account.updates).toEqual([{ mushi_sidebar_pages: { 'voice-reports': true } }])
  })

  it('lets the new key win over the old list, which a stale tab may still write', async () => {
    await mount()
    await act(async () =>
      mod.syncSidebarPagesFromAccount({ mushi_sidebar_pages: { 'bug-clusters': false }, mushi_labs: ['voice-reports'] }),
    )
    await settle()
    expect(latest!.choices).toEqual({ 'bug-clusters': false })
    expect(latest!.isShown('voice-reports')).toBe(false)
    expect(account.updates).toEqual([])
  })

  it("sends this browser's choices up when the account has none", async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ 'code-map': false }))
    await mount()
    await act(async () => mod.syncSidebarPagesFromAccount({}))
    await settle()
    expect(account.updates).toEqual([{ mushi_sidebar_pages: { 'code-map': false } }])
  })

  it('sends nothing when neither the account nor this browser has a choice', async () => {
    await mount()
    await act(async () => mod.syncSidebarPagesFromAccount(undefined))
    await settle()
    expect(account.updates).toEqual([])
  })
})
