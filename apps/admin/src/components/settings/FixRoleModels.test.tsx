/**
 * @vitest-environment jsdom
 */

/**
 * Plan / Write / Review models under "Who writes the fixes" (ADR 0140): nothing unless the
 * release flag is on; a row per role, "Auto" unless set; the model the last fix used by its name, and
 * why behind the (i) in words, never a symbol (owner, 2026-12-18); a choice saves { role, model }.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PROJECT = '55555555-5555-4555-8555-555555555555'
const state = vi.hoisted(() => ({
  get: null as Record<string, unknown> | null,
  puts: [] as unknown[],
}))

vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      state.puts.push(JSON.parse(init.body ?? 'null'))
      return { ok: true, data: {} }
    }
    return { ok: true, data: state.get }
  }),
}))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LAST = { source: 'optimiser', model: 'gpt-6.1-terra', model_id: 'gpt-6.1-terra', pool: 'other', lambda: 0.165, lambda_opp: 0.165, lambda_pace: 0, quality_mean: 0.29, quality_sample: 0.31, ci_low: 0.2, ci_high: 0.38, cost_value: 0.66, cost_source: 'list_price', plan_ran: false, plan_uplift: 0.02, plan_threshold: 0.11, created_at: '2026-12-15T12:00:00Z' }
const ON = {
  on: true,
  can_change: true,
  roles: {
    plan: { setting: null, choices: ['gpt-6.3-astra', 'gemini-4-neon'], last: LAST },
    write: { setting: 'claude-opus-5-5?effort=medium', choices: ['claude-opus-5-5', 'gpt-6.3-astra'], last: null },
    review: { setting: null, choices: ['claude-opus-5-5'], last: null },
  },
}

let root: Root | null = null
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  state.puts = []
})
afterEach(() => {
  act(() => root?.unmount())
  container.remove()
  root = null
})

async function render() {
  const { FixRoleModels } = await import('./FixRoleModels')
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(FixRoleModels, { projectId: PROJECT }))
  })
}

describe('FixRoleModels', () => {
  it('draws nothing while the release flag is off', async () => {
    state.get = { on: false }
    await render()
    expect(container.querySelector('[data-testid="fix-role-models"]')).toBeNull()
  })

  it('shows Auto or the saved model per role, and the last model by its name with why in words', async () => {
    state.get = ON
    await render()
    const selects = [...container.querySelectorAll('select')]
    expect(selects.map((s) => s.getAttribute('aria-label'))).toEqual(['When to plan', 'Plan model', 'Write model', 'Review model'])
    expect(selects.map((s) => s.value)).toEqual(['', '', 'claude-opus-5-5?effort=medium', ''])
    // A skipped plan step says so; its (i) says why.
    const plan = container.querySelector('[data-testid="fix-role-last-plan"]')!
    expect(plan.textContent).toContain('Skipped last time')
    const why = plan.querySelector('[aria-label]')!.getAttribute('aria-label')!
    expect(why).toContain('Mushi Mushi picked GPT 6.1 Terra on')
    expect(why).toContain('about 29 in 100 of its fixes to pass')
    expect(why).toContain('A run costs $0.66.')
    expect(why).toContain('No plan was written')
    // A set role shows no last pick.
    expect(container.querySelector('[data-testid="fix-role-last-write"]')).toBeNull()
    // No symbol and no model id is read on screen.
    const shown = container.querySelector('[data-testid="fix-role-models"]')!.textContent!
    expect(shown).not.toMatch(/[λθ]|p̂|gpt-|claude-|gemini-/)
  })

  it("says whose figure the cost is when it was copied from the release before", async () => {
    const last = { ...LAST, model: 'claude-opus-5-7', model_id: 'claude-opus-5-7', cost_value: 0.72, plan_ran: null, candidates: [{ model: 'claude-opus-5-5' }, { model: 'claude-opus-5-7', cost_inherited_from: 'claude-opus-5-5' }] }
    state.get = { ...ON, roles: { ...ON.roles, review: { ...ON.roles.review, last } } }
    await render()
    const why = container.querySelector('[data-testid="fix-role-last-review"] [aria-label]')!.getAttribute('aria-label')!
    expect(why).toContain('A run is expected to cost $0.72, the figure for Claude Opus 5.5.')
  })

  it('says a cost is partly the earlier release\'s once some runs of its own are in it', async () => {
    const last = { ...LAST, model: 'claude-opus-5-7', model_id: 'claude-opus-5-7', cost_value: 0.72, cost_source: 'blend', plan_ran: null, candidates: [{ model: 'claude-opus-5-7', cost_inherited_from: 'claude-opus-5-5' }] }
    state.get = { ...ON, roles: { ...ON.roles, review: { ...ON.roles.review, last } } }
    await render()
    const why = container.querySelector('[data-testid="fix-role-last-review"] [aria-label]')!.getAttribute('aria-label')!
    expect(why).toContain('A run is expected to cost $0.72, partly from the figure for Claude Opus 5.5.')
  })

  it('names the last model in use, and a viewer reads the choice instead of a dead control', async () => {
    state.get = { ...ON, can_change: false, roles: { ...ON.roles, plan: { ...ON.roles.plan, last: { ...LAST, plan_ran: true } } } }
    await render()
    expect(container.querySelector('[data-testid="fix-role-last-plan"]')!.textContent).toContain('Last used GPT 6.1 Terra')
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="fix-role-write"]')!.textContent).toContain('Claude Opus 5.5')
  })

  it('saves a choice, and Auto saves null', async () => {
    state.get = ON
    await render()
    const [, plan, write] = [...container.querySelectorAll('select')]
    await act(async () => {
      plan!.value = 'gemini-4-neon'
      plan!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      write!.value = ''
      write!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.puts).toEqual([{ role: 'plan', model: 'gemini-4-neon' }, { role: 'write', model: null }])
  })

  it('sets when to plan: Always, Never, or back to the optimiser', async () => {
    state.get = ON
    await render()
    const mode = container.querySelector('select[aria-label="When to plan"]') as HTMLSelectElement
    await act(async () => {
      mode.value = 'off'
      mode.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.puts).toEqual([{ plan_mode: 'off' }])
  })

  it('marks an estimated cost, never presents it as a price', async () => {
    const { costText } = await import('./FixRoleModels')
    expect(costText({ cost_value: 12, cost_source: 'estimated', cost_unit: 'usd' })).toBe('about $12.00')
    expect(costText({ cost_value: 4.21, cost_source: 'list_price', cost_unit: 'usd' })).toBe('$4.21')
    // A metered pool is priced in its own percent, never shown as dollars.
    expect(costText({ cost_value: 0.1, cost_source: 'list_price', cost_unit: 'pct' })).toBe("0.10% of the account's credit")
    expect(costText({ cost_value: null, cost_source: null })).toBeNull()
  })
})
