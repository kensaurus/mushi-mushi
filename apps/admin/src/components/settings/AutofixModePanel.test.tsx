/**
 * @vitest-environment jsdom
 */

/**
 * The autonomy dial on Settings → General (ADR 0075 §5): one control, three
 * positions, saved through POST /v1/admin/projects/:id/autofix/toggle { mode }.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOFIX_MODE_OPTIONS, autofixModeHelp, isAutofixMode } from './autofixMode'

const PROJECT = '55555555-5555-4555-8555-555555555555'
const state = vi.hoisted(() => ({
  get: { autofix_enabled: false, autofix_mode: 'diagnose_only', can_toggle: true } as Record<string, unknown>,
  posts: [] as Array<{ path: string; body: unknown }>,
  postOk: true,
}))

vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      state.posts.push({ path, body: JSON.parse(init.body ?? 'null') })
      return state.postOk ? { ok: true, data: {} } : { ok: false, error: { code: 'FORBIDDEN', message: 'no' } }
    }
    return { ok: true, data: state.get }
  }),
}))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('autofixMode words', () => {
  it('has the three positions in order, new apps first', () => {
    expect(AUTOFIX_MODE_OPTIONS.map((o) => o.id)).toEqual(['diagnose_only', 'on_request', 'confident'])
    expect(AUTOFIX_MODE_OPTIONS.map((o) => o.label)).toEqual(['Diagnose only', 'Draft a fix when I ask', 'Draft fixes for confident diagnoses'])
  })

  it('reads an unknown position as Diagnose only, like the server', () => {
    expect(isAutofixMode('auto')).toBe(false)
    expect(autofixModeHelp(null)).toBe(autofixModeHelp('diagnose_only'))
  })
})

describe('AutofixModePanel', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    state.posts = []
    state.postOk = true
    state.get = { autofix_enabled: false, autofix_mode: 'diagnose_only', can_toggle: true }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render() {
    const { AutofixModePanel } = await import('./AutofixModePanel')
    await act(async () => {
      root.render(createElement(AutofixModePanel))
    })
    await act(async () => {})
  }
  const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const checked = () => radios().find((r) => r.getAttribute('aria-checked') === 'true')?.textContent

  it('shows one three-option control at the saved position', async () => {
    await render()
    expect(radios()).toHaveLength(3)
    expect(checked()).toBe('Diagnose only')
    expect(container.textContent).toContain('never writes a fix')
  })

  it('saves the chosen position as { mode }', async () => {
    await render()
    await act(async () => radios()[1]!.click())
    expect(state.posts).toEqual([{ path: `/v1/admin/projects/${PROJECT}/autofix/toggle`, body: { mode: 'on_request' } }])
    expect(checked()).toBe('Draft a fix when I ask')
  })

  // REGRESSION (2027-01-01): "Nothing merges without you, in any setting." stood here with "Decide for me" on.
  it.each([
    [true, 'Decide for me is on: approved fixes merge by themselves, except those that need a person.'],
    [false, 'Nothing merges without you.'],
  ])('says who merges, as "Decide for me" stands (%s)', async (auto_decide, words) => {
    state.get = { ...state.get, auto_decide }
    await render()
    expect(container.textContent).toContain(words)
    expect(container.textContent).not.toContain('in any setting')
  })

  it('says nothing about merging when the switch was not sent', async () => {
    await render()
    expect(container.textContent).not.toMatch(/merge/)
  })

  it('goes back to the saved position when the server refuses', async () => {
    state.postOk = false
    await render()
    await act(async () => radios()[2]!.click())
    expect(checked()).toBe('Diagnose only')
  })

  // ADR 0134: "confident" fixes on its own only the kinds of report whose fixes provably ship.
  it('under "confident", lists the kinds it fixes on its own, or says none qualifies yet', async () => {
    state.get = { autofix_enabled: true, autofix_mode: 'confident', can_toggle: true, certified_kinds: ["Mushi Mushi's own check findings with a deep diagnosis"] }
    await render()
    const line = () => container.querySelector('[data-testid="autofix-certified-kinds"]')?.textContent
    // Text walls round 3: the kinds sit in a fold under one line, each one its own item.
    expect(line()).toContain('Starts fixes on its own for these kinds of report')
    expect(container.querySelector('[data-testid="autofix-certified-kinds"] li')?.textContent).toBe("Mushi Mushi's own check findings with a deep diagnosis")
    expect(line()).not.toMatch(/\d/)
    act(() => root.unmount())
    root = createRoot(container)
    state.get = { autofix_enabled: true, autofix_mode: 'confident', can_toggle: true, certified_kinds: [] }
    await render()
    expect(line()).toMatch(/^No kind of report has shipped often enough yet/)
    expect(line()).not.toContain('on one server')
    act(() => root.unmount())
    root = createRoot(container)
    state.get = { autofix_enabled: true, autofix_mode: 'confident', can_toggle: true, certified_kinds: [], certified_min_apps: 3 }
    await render()
    expect(line()).toContain('This counts fixes from at least 3 apps on one server; with fewer apps, nothing starts on its own.')
    act(() => root.unmount())
    root = createRoot(container)
    state.get = { autofix_enabled: true, autofix_mode: 'on_request', can_toggle: true, certified_kinds: ['x'] }
    await render()
    expect(line()).toBeUndefined()
  })

  it('is read-only for someone who may not change it', async () => {
    state.get = { autofix_enabled: true, autofix_mode: 'on_request', can_toggle: false }
    await render()
    expect(radios().every((r) => r.disabled)).toBe(true)
    expect(container.textContent).toContain('Only a project owner or admin can change this.')
  })

  // ADR 0121: a position nobody chose is the safe one, never "on their own".
  it('reads an older server that sends only the switch as "when I ask", and says it is not chosen', async () => {
    state.get = { autofix_enabled: true, can_toggle: true }
    await render()
    expect(checked()).toBeUndefined()
    expect(container.textContent).toContain('Until you pick, Mushi Mushi works as “Draft a fix when I ask”')
  })

  // P-AF1 (live on glot 2026-12-05): a NULL position showed "Draft a fix when I ask" selected and a
  // click on it did nothing (no save, no toast). Nothing is selected now, and the click saves.
  it('a position nobody chose shows none selected, and a click on the fallback saves it', async () => {
    state.get = { autofix_enabled: true, autofix_mode: null, can_toggle: true }
    await render()
    expect(checked()).toBeUndefined()
    expect(container.textContent).toContain('Not chosen yet')
    await act(async () => radios()[1]!.click())
    expect(state.posts).toEqual([{ path: `/v1/admin/projects/${PROJECT}/autofix/toggle`, body: { mode: 'on_request' } }])
    expect(checked()).toBe('Draft a fix when I ask')
    expect(container.textContent).not.toContain('Not chosen yet')
  })

  // user-walk 2026-12-06: who writes the fixes is chosen here once fixes are on; Diagnose only writes none.
  it('asks who writes the fixes only once fixes are on', async () => {
    await render()
    expect(container.querySelector('[data-testid="fix-agent-choice"]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(container)
    state.get = { autofix_enabled: true, autofix_mode: 'on_request', can_toggle: true, agent: 'cursor_cloud', can_change: true, cursor_key: true }
    await render()
    const choice = container.querySelector('[data-testid="fix-agent-choice"]')!
    expect(choice.querySelectorAll('[role="radio"]')).toHaveLength(3)
    expect(choice.querySelector('[aria-checked="true"]')?.textContent).toBe('Cursor Cloud')
  })

  it('a refused first save goes back to "Not chosen yet"', async () => {
    state.get = { autofix_enabled: false, autofix_mode: null, can_toggle: true }
    state.postOk = false
    await render()
    await act(async () => radios()[0]!.click())
    expect(checked()).toBeUndefined()
    expect(container.textContent).toContain('Not chosen yet')
  })
})
