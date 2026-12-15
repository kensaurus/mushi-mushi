/**
 * @vitest-environment jsdom
 */

/**
 * Plan / Write / Review models under "Who writes the fixes" (ADR 0140): nothing unless the
 * release flag is on; each role "Auto" unless set; the last pick as a mark (model, quality bar,
 * λ chip) with its numbers in the tooltip, never as a sentence; a choice saves { role, model }.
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

const LAST = { source: 'optimiser', model: 'gpt-6.3-astra?reasoning=high', model_id: 'gpt-6.3-astra', pool: 'other', lambda: 0, rho: 0.02, quality_mean: 0.071, quality_sample: 0.09, cost_value: null, cost_unit: 'usd', cost_source: 'unknown', created_at: '2026-12-15T12:00:00Z' }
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

  it('shows Auto or the saved model per role, and the last pick as a mark with λ', async () => {
    state.get = ON
    await render()
    const selects = [...container.querySelectorAll('select')]
    expect(selects.map((s) => s.getAttribute('aria-label'))).toEqual(['Plan model', 'Write model', 'Review model'])
    expect(selects.map((s) => s.value)).toEqual(['', 'claude-opus-5-5?effort=medium', ''])
    const plan = container.querySelector('[data-testid="fix-role-plan"]')!
    expect(plan.textContent).toContain('gpt-6.3-astra')
    expect(plan.querySelector('[data-testid="fix-role-lambda"]')!.textContent).toBe('λ 0.00')
    // A set role shows no optimiser mark.
    expect(container.querySelector('[data-testid="fix-role-write"] [data-testid="fix-role-lambda"]')).toBeNull()
    // No sentence restates the numbers: the row is labels, pickers and marks.
    expect(container.querySelector('[data-testid="fix-role-models"]')!.textContent!.split(/\s+/).length).toBeLessThan(30)
  })

  it('saves a choice, and Auto saves null', async () => {
    state.get = ON
    await render()
    const [plan, write] = [...container.querySelectorAll('select')]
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

  it('says unknown for a cost with no price, never a made-up number', async () => {
    const { costText } = await import('./FixRoleModels')
    expect(costText({ cost_value: null, cost_unit: 'usd' })).toBe('unknown')
    expect(costText({ cost_value: 0.5, cost_unit: 'pct' })).toBe('0.50% of pool')
    expect(costText({ cost_value: 4.21, cost_unit: 'usd' })).toBe('$4.21 list')
  })
})
