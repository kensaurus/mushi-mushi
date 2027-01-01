/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fullstack-audit/CheckPane.test.tsx
 * PURPOSE: The check in hand (every plan, ADR 0018) lists every open finding of its newest run with its
 *          file and line, and never reads an unfinished or old run as a pass. A `spend_cap_unset` finding
 *          applies its suggested caps through PATCH /v1/admin/settings only after confirmation, and never
 *          overwrites a cap that is set by then. A dismissal needs a reason.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch, apiFetchMutate, toast } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiFetchMutate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch, apiFetchMutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { groupFindingsByCheck, type GateFindingsPayload } from '../../lib/gateFindings'
import { CheckPane } from './CheckPane'
import { checkReason, checkWord, HOLES_GATE, isQuiet } from './checkWords'
import { comprehensionProblems } from '../../lib/comprehension'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

const changed = vi.fn()
/** Every check of the payload, each in its pane. */
function render(data: GateFindingsPayload = payload) {
  const panes = groupFindingsByCheck(data).map((group) => createElement(CheckPane, { key: group.gate, projectId: 'p1', group, onChanged: changed }))
  act(() => root.render(createElement(MemoryRouter, null, ...panes)))
}
const pane = (gate: string) => container.querySelector<HTMLElement>(`[data-check="${gate}"]`)!

const button = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

const payload = {
  runs: [
    { id: 'radar-new', gate: 'radar', status: 'warn', started_at: '2026-10-02T00:00:00Z' },
    { id: 'radar-old', gate: 'radar', status: 'warn', started_at: '2026-10-01T00:00:00Z' },
    { id: 'design-1', gate: 'design_drift', status: 'fail', summary: { phase: 'scan' }, started_at: '2026-10-02T00:00:00Z' },
  ],
  findings: [
    {
      id: 'f-cap', gate_run_id: 'radar-new', severity: 'warn', rule_id: 'spend_cap_unset', message: 'No monthly AI budget is set.',
      file_path: null, line: null, allowlisted: false,
      suggested_fix: { kind: 'console', method: 'PATCH', endpoint: '/v1/admin/settings', values: { monthly_llm_budget_usd: 25, autofix_max_spend_usd: 2 } },
    },
    { id: 'f-old', gate_run_id: 'radar-old', severity: 'warn', rule_id: 'spend_cap_unset', message: 'stale', file_path: null, allowlisted: false },
    { id: 'f-design', gate_run_id: 'design-1', severity: 'error', rule_id: 'off_token_color', message: 'Hex colour off the palette', file_path: 'src/Button.tsx', line: 12, allowlisted: false },
    { id: 'f-allow', gate_run_id: 'design-1', severity: 'error', rule_id: 'off_token_color', message: 'accepted', file_path: 'src/X.tsx', line: 1, allowlisted: true },
  ],
}

describe('CheckPane', () => {
  it('lists the newest open findings with file, line and a plain-English check name', () => {
    render()
    expect(pane('design_drift').querySelector('h3')!.textContent).toBe('Code off the design tokens')
    expect(pane('design_drift').textContent).toContain('src/Button.tsx:12')
    expect(pane('design_drift').querySelector('h4')!.textContent).toBe('Colour off the design tokens')
    expect(pane('radar').textContent).toContain('No monthly AI budget is set.')
    expect(container.textContent).not.toContain('stale')
    expect(container.textContent).not.toContain('accepted')
  })

  it('shows ten of a rule and the rest on request, and one prompt covers them all', async () => {
    const findings = Array.from({ length: 230 }, (_, i) => ({ id: `f-${i}`, gate_run_id: 'design-1', severity: 'error', rule_id: 'off_token_color', message: `Hex ${i}`, file_path: `src/C${i}.tsx`, line: 1, allowlisted: false }))
    render({ runs: [payload.runs[2]], findings })
    const rows = () => container.querySelectorAll('[data-testid="gate-finding-row"]').length
    expect(rows()).toBe(10)
    expect(button('Fix all 230: copy prompt')).toBeDefined()
    await act(async () => button('Show 220 more')!.click())
    expect(rows()).toBe(230)
  })

  it('puts one rule at two severities in two parts, worst first', () => {
    render({ runs: [payload.runs[2]], findings: [
      { id: 'a', gate_run_id: 'design-1', severity: 'warn', rule_id: 'off_token_color', message: 'A' },
      { id: 'b', gate_run_id: 'design-1', severity: 'error', rule_id: 'off_token_color', message: 'B' },
    ] })
    expect([...container.querySelectorAll('section')].map((x) => x.textContent!.match(/Error|Warning/)![0])).toEqual(['Error', 'Warning'])
  })

  it('never reads an unfinished, a failed or an old run as a pass', () => {
    const now = new Date().toISOString()
    render({ runs: [
      { id: 'a', gate: 'crawl', status: 'error', started_at: now },
      { id: 'b', gate: 'api_contract', status: 'fail', started_at: now },
      { id: 'c', gate: 'ci_drift', status: 'pass', started_at: '2026-01-01T00:00:00Z' },
      { id: 'd', gate: 'code_health', status: 'pass', started_at: now },
    ], findings: [] })
    expect(pane('crawl').textContent).toContain('Not checked')
    expect(pane('crawl').textContent).toContain('could not finish, so its result is unknown')
    expect(pane('api_contract').textContent).toContain('The run failed and listed no finding.')
    expect(pane('ci_drift').textContent).toContain('Not checked')
    expect(pane('ci_drift').textContent).toContain('run it again before acting on it')
    expect(pane('code_health').textContent).toContain('Nothing was open in this run.')
    // The page shows one pane at a time.
    for (const gate of ['crawl', 'api_contract', 'ci_drift', 'code_health']) expect(comprehensionProblems(pane(gate))).toEqual([])
  })

  /** The button's settings reads. */
  function serve(settings: Array<{ ok: boolean; data?: Record<string, unknown>; error?: { message: string } }>) {
    let n = 0
    apiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/v1/admin/settings')) return settings[Math.min(n++, settings.length - 1)]
      return { ok: true, data: null }
    })
  }
  const unset = { ok: true, data: { monthly_llm_budget_usd: null, autofix_max_spend_usd: null } }

  it('applies the suggested caps only after confirming, to the finding’s project', async () => {
    serve([unset])
    apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
    render()
    await flush()

    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/settings?project_id=p1', { cache: 'no-store' })
    expect(apiFetchMutate).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Monthly AI budget: $25.')
    expect(document.body.textContent).not.toContain('left as they are')

    await act(async () => {
      button('Apply caps')!.click()
    })
    await flush()
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/settings?project_id=p1', {
      method: 'PATCH',
      body: JSON.stringify({ monthly_llm_budget_usd: 25, autofix_max_spend_usd: 2 }),
    })
    expect(toast.success).toHaveBeenCalled()
    expect(container.textContent).toContain('Applied. This check clears on its next daily run.')
  })

  it('never overwrites a cap set after the daily check ran', async () => {
    serve([{ ok: true, data: { monthly_llm_budget_usd: 80, autofix_max_spend_usd: null } }])
    apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    expect(document.body.textContent).not.toContain('Monthly AI budget: $25.')
    expect(document.body.textContent).toContain('Already set since the check ran, left as they are: Monthly AI budget.')
    await act(async () => {
      button('Apply caps')!.click()
    })
    await flush()
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/settings?project_id=p1', {
      method: 'PATCH',
      body: JSON.stringify({ autofix_max_spend_usd: 2 }),
    })
  })

  it('re-reads at confirm time and drops a cap set while the dialog was open', async () => {
    serve([unset, { ok: true, data: { monthly_llm_budget_usd: null, autofix_max_spend_usd: 9 } }])
    apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    await act(async () => {
      button('Apply caps')!.click()
    })
    await flush()
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/admin/settings?project_id=p1', {
      method: 'PATCH',
      body: JSON.stringify({ monthly_llm_budget_usd: 25 }),
    })
    expect(toast.success.mock.calls[0][1]).toContain('Left as they were: Auto-fix spend limit.')
  })

  it('says the caps are already set and sends nothing when every suggested cap exists', async () => {
    serve([{ ok: true, data: { monthly_llm_budget_usd: 80, autofix_max_spend_usd: 4 } }])
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    expect(apiFetchMutate).not.toHaveBeenCalled()
    expect(button('Apply caps')).toBeUndefined()
    expect(container.textContent).toContain('These caps are already set. This check clears on its next daily run.')
  })

  it('sends nothing when the current caps cannot be read', async () => {
    serve([{ ok: false, error: { message: 'Database error' } }])
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    expect(apiFetchMutate).not.toHaveBeenCalled()
    expect(button('Apply caps')).toBeUndefined()
    expect(toast.error).toHaveBeenCalledWith('Could not check the current spend caps', 'Database error')
    expect(button('Apply suggested caps')).toBeDefined()
  })

  it('keeps the button when the save is refused', async () => {
    serve([unset])
    apiFetchMutate.mockResolvedValue({ ok: false, error: { message: 'Only project admins can change settings' } })
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    await act(async () => {
      button('Apply caps')!.click()
    })
    await flush()
    expect(toast.error).toHaveBeenCalledWith('Could not apply the suggested caps', 'Only project admins can change settings')
    expect(button('Apply suggested caps')).toBeDefined()
  })

  it('explains a 403 without mentioning credentials', async () => {
    serve([unset])
    apiFetchMutate.mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Only organization owners and admins can change credentials.' },
    })
    render()
    await flush()
    await act(async () => {
      button('Apply suggested caps')!.click()
    })
    await flush()
    await act(async () => {
      button('Apply caps')!.click()
    })
    await flush()
    expect(toast.error).toHaveBeenCalledWith(
      'Could not apply the suggested caps',
      'Only team owners and admins can change spend caps. Ask one of them to apply these.',
    )
  })

  it('shows members and viewers the next step instead of the button', async () => {
    apiFetch.mockImplementation(async (path: string) => {
      if (path === '/v1/org') return { ok: true, data: { organizations: [{ id: 'o1', role: 'viewer' }] } }
      if (path === '/v1/admin/entitlements') return { ok: true, data: { planId: 'pro', planName: 'Pro', featureFlags: {}, gatedRoutes: [], isSuperAdmin: false, hasProject: true, projectRole: 'viewer' } }
      return { ok: true, data: null }
    })
    render()
    await flush()
    expect(button('Apply suggested caps')).toBeUndefined()
    expect(container.textContent).toContain('Only team owners and admins can set spend caps')
    // Viewers are read-only on the server: no Dismiss either.
    expect(button('Dismiss')).toBeUndefined()
  })
})

describe('Dismiss a finding', () => {
  const DISMISS_PATH = '/v1/admin/projects/p1/gate-findings/f-design/dismiss'
  const designDismiss = () => [...pane('design_drift').querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Dismiss')

  async function type(value: string) {
    const input = document.body.querySelector('input') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('needs a reason, then posts it to the finding’s project and has the page read the findings again', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: { organizations: [] } })
    apiFetchMutate.mockResolvedValue({ ok: true, data: { id: 'f-design', alreadyDismissed: false } })
    render()
    await flush()
    expect(container.textContent).toContain('Hex colour off the palette')

    await act(async () => {
      designDismiss()!.click()
    })
    await flush()
    expect(document.body.textContent).toContain('Why is this not a problem?')

    // Too short: refused in the dialog, nothing sent.
    await type('ab')
    await act(async () => {
      button('Dismiss finding')!.click()
    })
    await flush()
    expect(apiFetchMutate).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('at least 3 characters')

    await type('Brand colour, allowed on purpose')
    await act(async () => {
      button('Dismiss finding')!.click()
    })
    await flush()
    expect(apiFetchMutate).toHaveBeenCalledTimes(1)
    expect(apiFetchMutate).toHaveBeenCalledWith(DISMISS_PATH, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Brand colour, allowed on purpose' }),
    })
    expect(toast.success).toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(button('Dismiss finding')).toBeUndefined()
  })

  it('keeps the finding and says why when the server refuses', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: { organizations: [] } })
    apiFetchMutate.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers have read-only access.' } })
    render()
    await flush()
    await act(async () => {
      designDismiss()!.click()
    })
    await flush()
    await type('Not a problem here')
    await act(async () => {
      button('Dismiss finding')!.click()
    })
    await flush()
    expect(toast.error).toHaveBeenCalled()
    expect(toast.error.mock.calls[0][0]).toBe('Could not dismiss the finding')
    expect(container.textContent).toContain('Hex colour off the palette')
  })
})

// Console audit 2026-11-21: "Open schema changes →" led to a different scan that said "No baseline scan yet".
describe('the button to the page that owns a check', () => {
  const run = (gate: string) => ({ runs: [{ id: 'r', gate, status: 'fail', started_at: '2026-11-21T03:05:00Z' }], findings: [] })
  it('leads to that page, and is not there when the findings live here', () => {
    render(run('code_health'))
    expect(container.querySelector('a[href="/health?view=code"]')!.textContent).toContain('Open App weight')
    render(run('schema_drift'))
    expect(container.querySelector('a[href^="/fullstack-audit"]')).toBeNull()
    expect(container.querySelector('a[href="/health?view=schema"]')).toBeNull()
  })
})

// Consistency pass 2026-12-06: a check last run two months ago still read "Passing".
describe('check words', () => {
  const check = (status: string, stale: boolean, open: number, severity = 'warn', gate = 'crawl') =>
    ({ gate, status, stale, open, findings: Array.from({ length: open }, () => ({ severity })) }) as unknown as Parameters<typeof checkWord>[0]

  it('asks nobody to act on notes alone, except an upgrade to make', () => {
    expect(checkWord(check('warn', false, 2, 'info'))).toBe('ok')
    expect(isQuiet(check('warn', false, 2, 'info'))).toBe(true)
    expect(isQuiet(check('warn', false, 2))).toBe(false)
    expect(checkWord(check('warn', true, 2, 'info'))).toBe('not_checked')
    expect(checkWord(check('warn', false, 2, 'info', HOLES_GATE))).toBe('needs_you')
  })

  it('maps each check state to OK / Needs you / Not checked', () => {
    expect(checkWord(check('fail', false, 3))).toBe('blocks')
    expect(checkWord(check('warn', false, 2))).toBe('needs_you')
    expect(checkWord(check('pass', false, 0))).toBe('ok')
    expect(checkWord(check('pass', true, 0))).toBe('not_checked')
    expect(checkWord(check('fail', true, 3))).toBe('not_checked')
    expect(checkWord(check('error', false, 0))).toBe('not_checked')
  })

  it('says after the word what is open, or why there is no answer', () => {
    const g = { gate: 'crawl', ranAt: new Date(Date.now() - 23 * 86_400_000).toISOString(), commitSha: null, rules: [], findings: [] }
    expect(checkReason({ ...g, status: 'pass', stale: false, open: 0 })).toBe('Nothing open')
    expect(checkReason({ ...g, status: 'pass', stale: true, open: 0 })).toBe('23 days old: run it again')
    expect(checkReason({ ...g, status: 'error', stale: false, open: 0 })).toBe('The last run could not finish')
    expect(checkReason({ ...g, status: 'fail', stale: false, open: 0 })).toBe('Failed with no finding listed')
  })
})
