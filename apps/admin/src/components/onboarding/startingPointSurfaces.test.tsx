/**
 * @vitest-environment jsdom
 */
/**
 * Where the starting point can be changed and what it opens (ADR 0128 decisions 3 and 6):
 * "Change" on Home's First steps opens the same question inline; Settings › Display & sidebar shows the
 * answer only where it applies or was picked; the pull request goal's step 2 is GitHub.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ supabase: { auth: { updateUser: vi.fn(async () => ({ error: null })) } } }))
vi.mock('../../lib/track', () => ({ trackSelf: vi.fn() }))

import { ActivationChecklist } from '../home/ActivationChecklist'
import { StartingPointSettings } from '../settings/StartingPointSettings'
import { GoalFirstStep } from './GoalFirstStep'
import { resetStartingPointCache } from '../../lib/startingPoint'
import type { FirstStepsView } from '../../lib/firstStepsCopy'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.localStorage.clear()
  resetStartingPointCache()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.localStorage.clear()
  resetStartingPointCache()
})
const render = (el: ReturnType<typeof createElement>) => act(() => root.render(createElement(MemoryRouter, null, el)))
const byTestId = (id: string) => host.querySelector(`[data-testid="${id}"]`)

const view: FirstStepsView = {
  goal: 'agent',
  rows: [
    { id: 'editor', label: 'Connect your editor', done: true, optional: false },
    { id: 'sdk', label: 'Add the report button', done: false, optional: false },
  ],
  doneCount: 1,
  total: 2,
  next: { id: 'sdk', label: 'Add the report button', to: '/onboarding?tab=sdk' },
  guide: { label: 'MCP quickstart', path: '/quickstart/mcp' },
}

describe("Home's First steps", () => {
  it('opens the same question on Change and saves the new answer', async () => {
    const onChoose = vi.fn()
    render(createElement(ActivationChecklist, { view, startingPoint: { goal: 'agent', onChoose } }))
    expect(byTestId('home-first-steps-guide')!.getAttribute('href')).toContain('/quickstart/mcp')
    act(() => (byTestId('home-first-steps-change') as HTMLButtonElement).click())
    const picked = host.querySelector<HTMLInputElement>('input[value="agent"]')!
    expect(picked.checked).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value="pr_check"]')!.click())
    await act(async () => (byTestId('home-starting-point-submit') as HTMLButtonElement).click())
    expect(onChoose).toHaveBeenCalledWith('pr_check')
    expect(byTestId('home-first-steps')).toBeTruthy()
  })

  it('has no Change where the starting point does not apply', () => {
    render(createElement(ActivationChecklist, { view }))
    expect(byTestId('home-first-steps-change')).toBeNull()
  })
})

describe('Settings › Display & sidebar: Starting point', () => {
  it('is hidden where it does not apply and nothing was picked', () => {
    render(createElement(StartingPointSettings, { applies: false }))
    expect(byTestId('settings-starting-point')).toBeNull()
  })

  it('shows the answer and lets it change', async () => {
    render(createElement(StartingPointSettings, { applies: true }))
    expect(byTestId('settings-starting-point-current')!.textContent).toContain('Not picked yet.')
    act(() => (byTestId('settings-starting-point-change') as HTMLButtonElement).click())
    act(() => host.querySelector<HTMLInputElement>('input[value="mobile"]')!.click())
    await act(async () => (byTestId('settings-starting-point-picker-submit') as HTMLButtonElement).click())
    expect(window.localStorage.getItem('mushi:starting-point')).toBe('mobile')
    expect(byTestId('settings-starting-point-current')!.textContent).toContain('Catch bugs in my mobile app')
  })
})

describe('the first run, step 2', () => {
  it('starts checking pull requests with GitHub', () => {
    render(createElement(GoalFirstStep, { goal: 'pr_check', projectName: 'demo', setupProgress: { done: 2, total: 4 } }))
    expect(byTestId('onboarding-goal-next')!.getAttribute('href')).toBe('/connect#connect-github')
  })

  it('starts running Mushi yourself with the self-hosting guide', () => {
    render(createElement(GoalFirstStep, { goal: 'self_host', projectName: 'demo', setupProgress: { done: 2, total: 4 } }))
    expect(byTestId('onboarding-goal-next')!.getAttribute('href')).toContain('/self-hosting/docker-compose')
  })
})
