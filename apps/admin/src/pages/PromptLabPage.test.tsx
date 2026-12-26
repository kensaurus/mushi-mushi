/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/PromptLabPage.test.tsx
 * PURPOSE: What AI prompts does, apart from how it looks: the one recommendation and its button, the step that
 *          is open, and what each button sends. A version never gets more reports, or replaces the one in use,
 *          without the approval dialog.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptLabData, PromptVersion } from '../components/prompt-lab/types'
import type { PromptGovernanceData } from '../components/prompt-lab/rolloutApproval'
import { EMPTY_PROMPT_LAB_STATS } from '../components/prompt-lab/PromptLabStatsTypes'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  error: null as string | null,
  loading: false,
  reload: vi.fn(),
  sent: vi.fn(async (_path: string, _init?: { method?: string; body?: string }): Promise<unknown> => ({ ok: true, data: {} })),
}))

vi.mock('../lib/supabase', () => ({ apiFetch: mocks.sent }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path ? (mocks.answers[path] ?? null) : null,
    loading: mocks.loading,
    error: mocks.error,
    errorCode: null,
    reload: () => mocks.reload(path),
    lastFetchedAt: null,
    isValidating: false,
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => '1000000f-0000-4000-8000-000000000000' }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, children }: { title: string; children?: ReactNode }) => createElement('div', null, title, children) }))

import { PromptLabPage } from './PromptLabPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

function version(id: string, over: Partial<PromptVersion> = {}): PromptVersion {
  return {
    id, project_id: P, stage: 'stage2', version: id, prompt_template: `Text of ${id}`, is_active: false, is_candidate: true, traffic_percentage: 0,
    avg_judge_score: null, total_evaluations: 0, cost_usd_total: 0, avg_cost_usd: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    content_hash: `hash-${id}`, rollout_approved_at: '2026-12-02T00:00:00Z', ...over,
  }
}
const inUse = version('v1', { is_active: true, is_candidate: false, traffic_percentage: 100, avg_judge_score: 0.7, total_evaluations: 80 })
const passed = (id: string) => ({
  id: `run-${id}`, prompt_version_id: id, content_hash: `hash-${id}`, stage: 'stage2', version: id, model: 'm', case_count: 10, passed_count: 9, score: 0.9, min_score: 0.7,
  baseline_version: 'v1', baseline_score: 0.7, passed: true, created_at: new Date().toISOString(),
})

let host: HTMLDivElement
let root: Root
let at = ''
const Where = () => {
  const l = useLocation()
  at = l.pathname + l.search
  return null
}

function answer(prompts: PromptVersion[], governance: PromptGovernanceData = { evalRuns: [], proposals: [] }) {
  const data: PromptLabData = { prompts, dataset: { total: 12, labelled: 4, recentSamples: [] }, fineTuningJobs: [] }
  mocks.answers = {
    '/v1/admin/prompt-lab': data,
    '/v1/admin/prompt-lab/stats': { ...EMPTY_PROMPT_LAB_STATS, hasAnyProject: true, projectId: P, projectName: 'Shop', datasetTotal: 12, datasetLabelled: 4, topPriority: 'healthy' },
    '/v1/admin/prompt-lab/governance': governance,
  }
}
async function render(url = '/prompt-lab') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(PromptLabPage), createElement(Where))))
  })
}
// A dialog renders outside the page, so the whole document is searched.
const buttons = () => [...document.body.querySelectorAll('button')]
const button = (name: string) => buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name)
async function press(name: string) {
  const b = button(name)
  expect(b, `no button "${name}"`).toBeDefined()
  await act(async () => b!.click())
}
async function type(value: string) {
  const input = document.body.querySelector<HTMLInputElement>('input[type="number"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const calls = () => mocks.sent.mock.calls.map(([path, init]) => [init?.method ?? 'GET', path, init?.body ? JSON.parse(init.body) : null])

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.error = null
  mocks.loading = false
  mocks.reload.mockClear()
  mocks.sent.mockReset()
  mocks.sent.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

describe('AI prompts: the one recommendation', () => {
  it('starts a waiting test only through the approval, on the share the button names', async () => {
    answer([inUse, version('v2')], { evalRuns: [passed('v2')], proposals: [] })
    await render()
    expect(host.textContent).toContain('Diagnosis has a test version that gets no reports')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="prompt-lab-lead-action"]')!.click())
    expect(document.body.textContent).toContain('Test v2 on a share of reports?')
    expect(calls()).toEqual([])
    await press('Approve test')
    expect(calls()).toEqual([['POST', '/v1/admin/prompt-lab/prompts/v2/approve', { action: 'traffic', trafficPercentage: 10, evalRunId: 'run-v2', overrideReason: null, proposalId: null }]])
    expect(document.body.textContent).not.toContain('Test v2 on a share of reports?')
  })

  it('switches to a better version with its suggestion, so approving closes both', async () => {
    const better = version('v2', { traffic_percentage: 10, avg_judge_score: 0.9, total_evaluations: 40 })
    answer([inUse, better], {
      evalRuns: [passed('v2')],
      proposals: [{ id: 'prop1', project_id: P, stage: 'stage2', candidate_version_id: 'v2', active_version_id: 'v1', candidate_score: 0.9, active_score: 0.7, candidate_evals: 40, lift_pct: 28, reason: 'x', status: 'open', created_at: '2026-12-20T00:00:00Z' }],
    })
    await render()
    expect(host.textContent).toContain('A newer Diagnosis prompt scores 90% vs 70% for the one in use.')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="prompt-lab-lead-action"]')!.click())
    await press('Approve and switch')
    expect(calls()).toEqual([['POST', '/v1/admin/prompt-lab/prompts/v2/approve', { action: 'activate', trafficPercentage: null, evalRunId: 'run-v2', overrideReason: null, proposalId: 'prop1' }]])
  })

  it('leads to Triage grading when a test has too few grades', async () => {
    answer([inUse, version('v2', { traffic_percentage: 10 })])
    await render()
    expect(host.textContent).toContain('has no grades yet: 30 needed')
    await press('Open grading')
    expect(at).toBe('/judge?action=run')
  })

  it('offers no button when nothing is being tested', async () => {
    answer([inUse])
    await render()
    expect(host.textContent).toContain('Each step runs one prompt; nothing is being tested.')
    expect(host.querySelector('[data-testid="prompt-lab-lead-action"]')).toBeNull()
  })
})

describe('AI prompts: the open step', () => {
  const filter = version('f1', { stage: 'stage1', is_active: true, is_candidate: false, traffic_percentage: 100, avg_judge_score: 0.8 })

  // The page hides its line, not the line itself (it was a zero-only case in snapshot-strips.test).
  it('without prompts it says so once, with no line about grades or tests', async () => {
    answer([])
    await render()
    expect(host.textContent).toContain('No prompts yet')
    expect(host.querySelector('[data-testid="page-status"]')).toBeNull()
  })

  it('opens the step the recommendation speaks of, and another when its row is pressed', async () => {
    answer([filter, inUse, version('v2')])
    await render()
    expect(button('Clone prompt v2')).toBeDefined()
    expect(button('Clone prompt f1')).toBeUndefined()
    const row = buttons().find((b) => b.textContent?.startsWith('Fast filter'))!
    await act(async () => row.click())
    expect(button('Clone prompt f1')).toBeDefined()
    expect(button('Clone prompt v2')).toBeUndefined()
  })

  it('opens the step a link names', async () => {
    answer([filter, inUse, version('v2')])
    await render('/prompt-lab?tab=prompts&stage=stage1')
    expect(button('Clone prompt f1')).toBeDefined()
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('unfolds fine-tuning for a link to it, and keeps it folded otherwise', async () => {
    const open = () => [...host.querySelectorAll('[aria-expanded]')].find((e) => e.textContent?.includes('fine-tuning'))?.getAttribute('aria-expanded')
    answer([inUse])
    await render()
    expect(open()).toBe('false')
    await act(async () => root.render(null))
    await render('/prompt-lab?tab=fine-tuning')
    expect(open()).toBe('true')
  })
})

describe('AI prompts: what a version may do', () => {
  it('a built-in version can only be cloned, and its copy gets no reports', async () => {
    answer([version('base', { project_id: null, is_active: true, is_candidate: false })])
    await render()
    for (const name of ['Edit prompt base', 'Delete prompt base', 'Switch to this']) expect(button(name)).toBeUndefined()
    await press('Clone prompt base')
    const [[method, path, body]] = calls() as [[string, string, Record<string, unknown>]]
    expect([method, path]).toEqual(['POST', '/v1/admin/prompt-lab/prompts'])
    expect(body).toMatchObject({ stage: 'stage2', promptTemplate: 'Text of base', trafficPercentage: 0 })
    expect(body.version).toMatch(/^base-fork-\d{4}$/)
  })

  it('fewer reports are saved at once, more need the approval', async () => {
    answer([inUse, version('v2', { traffic_percentage: 20 })])
    await render()
    await press('Choose how many reports v2 tests on')
    await type('5')
    await press('Save share')
    expect(calls()).toEqual([['PATCH', '/v1/admin/prompt-lab/prompts/v2', { trafficPercentage: 5 }]])
    mocks.sent.mockClear()
    await press('Choose how many reports v2 tests on')
    await type('50')
    await press('Save share')
    expect(calls()).toEqual([])
    expect(document.body.textContent).toContain('Test v2 on a share of reports?')
  })

  it('switching without a passed check needs an owner to write why', async () => {
    answer([inUse, version('v2')])
    await render()
    await press('Switch to this')
    await press('Continue')
    expect(document.body.textContent).toContain('This version has no golden-set check yet.')
    expect(button('Approve and switch')!.disabled).toBe(true)
    await press('Run the check')
    expect(calls()).toEqual([['POST', '/v1/admin/prompt-lab/prompts/v2/eval', null]])
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/prompt-lab/governance')
  })

  it('asks before it archives a version', async () => {
    answer([inUse, version('v2')])
    await render()
    await press('Delete prompt v2')
    expect(calls()).toEqual([])
    await press('Archive prompt')
    expect(calls()).toEqual([['DELETE', '/v1/admin/prompt-lab/prompts/v2', null]])
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/prompt-lab')
  })

  it('keeps the dialog open when the server refuses', async () => {
    answer([inUse, version('v2')], { evalRuns: [passed('v2')], proposals: [] })
    mocks.sent.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can approve.' } })
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="prompt-lab-lead-action"]')!.click())
    await press('Approve test')
    expect(button('Approve test')).toBeDefined()
    expect(mocks.reload).not.toHaveBeenCalled()
  })
})

describe('AI prompts: no answer yet', () => {
  it('says it could not load, with a way to try again', async () => {
    mocks.answers = {}
    mocks.error = 'No connection'
    await render()
    expect(host.querySelector('[data-testid="mushi-page-prompt-lab"]')).toBeNull()
    const retry = buttons().find((b) => /try again|retry/i.test(b.textContent ?? ''))!
    await act(async () => retry.click())
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/prompt-lab')
  })

  it('claims nothing while it loads', async () => {
    mocks.answers = {}
    mocks.loading = true
    await render()
    expect(host.textContent).not.toContain('nothing is being tested')
  })
})
