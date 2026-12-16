/**
 * @vitest-environment jsdom
 *
 * Security › Tenancy: the model row (detected waits for Confirm, confirmed shows Change), one mark
 * per rule with a ratio bar for per-table rules, the facts as chips, and Confirm sending the model
 * (column and table only) to the settings route.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenancyRun } from '../../lib/securityCheckView'

const state = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: string }> }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { method?: string; body?: string }) => {
    state.calls.push({ path, method: init?.method, body: init?.body })
    return { ok: true, data: {} }
  },
}))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { modelStatus, tenancyFacts, TenancySection } from './TenancySection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUN: TenancyRun = {
  status: 'model',
  files: false,
  reason: null,
  candidates: [{ column: 'company_id', root: 'companies', tables: 42 }],
  summary: {
    model: { column: 'company_id', root: 'companies', parent: null, source: 'detected', tables: 43 },
    marks: [
      { ruleId: 'tenant_policy_unscoped', bad: 0, of: 43 },
      { ruleId: 'tenant_write_unbound', bad: 36, of: 43 },
      { ruleId: 'tenant_fk_cross', bad: 9, of: null },
    ],
    facts: { keptOnDelete: 6, notJudged: [], publicSlices: ['published_apps.public_read'], reachedViaParent: [] },
  },
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.calls = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(run: TenancyRun | null, proposed = 0, choice: Parameters<typeof TenancySection>[0]['choice'] = null) {
  act(() => root.render(createElement(TenancySection, { projectId: 'p1', run, choice, proposed, onSaved: () => {} })))
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`)

describe('TenancySection', () => {
  it('a detected model waits for Confirm, and Confirm sends only the column and the table', async () => {
    render(RUN, 2)
    expect(q('security-tenancy-model')!.textContent).toContain('company_id → companies')
    expect(q('security-tenancy-proposed')!.textContent).toBe('2 findings file after you confirm.')
    await act(async () => { (q('security-tenancy-confirm') as HTMLButtonElement).click() })
    expect(state.calls).toEqual([{ path: '/v1/admin/projects/p1/security-check/settings', method: 'PUT', body: JSON.stringify({ tenancy: { column: 'company_id', root: 'companies' } }) }])
  })

  it('one mark per rule: passed, failed with a ratio bar, and a count for app-wide rules', () => {
    render(RUN)
    const marks = [...q('security-tenancy-marks')!.querySelectorAll('li')]
    expect(marks.map((li) => li.querySelector('[data-testid="status-mark"]')!.getAttribute('data-status'))).toEqual(['passed', 'failed', 'slow'])
    expect(marks[1]!.textContent).toContain('36/43')
    expect(marks[2]!.textContent).toContain('9')
  })

  it('a confirmed model has no Confirm and offers Change; the facts are chips', () => {
    render({ ...RUN, files: true, summary: { ...RUN.summary!, model: { ...RUN.summary!.model, source: 'confirmed' } } }, 0, { column: 'company_id', root: 'companies', confirmed: true })
    expect(q('security-tenancy-confirm')).toBeNull()
    expect(host.textContent).toContain('Change')
    expect(q('security-tenancy-facts')!.textContent).toBe('6 keep rows on delete1 public by design')
  })

  it('right after Confirm, before the next scan: confirmed, no Confirm button, and it says to scan', () => {
    render(RUN, 2, { column: 'company_id', root: 'companies', confirmed: true })
    expect(q('security-tenancy-confirm')).toBeNull()
    expect(host.textContent).toContain('Change')
    expect(q('security-tenancy-proposed')!.textContent).toBe('Confirmed. Scan now to file them.')
    expect(modelStatus(RUN, { column: 'company_id', root: 'companies', confirmed: true })).toBe('passed')
  })

  it('an app with no tenant column shows one grey line and nothing to act on', () => {
    render({ status: 'none', files: false, reason: 'No column names a tenant on enough tables.', candidates: [], summary: null })
    expect(q('security-tenancy-none')!.textContent).toBe('No column names a tenant on enough tables.')
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(modelStatus({ status: 'none', files: false, reason: null, candidates: [], summary: null })).toBe('idle')
    expect(tenancyFacts(null)).toEqual([])
  })
})
