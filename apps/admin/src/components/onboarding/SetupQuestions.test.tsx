/**
 * @vitest-environment jsdom
 *
 * The five questions in Set up (ADR 0170): nothing is sent before "See the changes" and nothing is set
 * before the press; answers survive a failure and a reload; an agent's plan is never replaced unseen.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Approval } from '../../lib/approvals'

const NOW: Record<string, unknown> = {
  'button.colour': 'auto', 'button.corner': 'bottom-right', 'button.theme': 'auto', 'button.label': '', 'screenshot.notice': '',
  'alerts.from': 'low', 'alerts.bug': true, 'alerts.fixStarted': true, 'alerts.fixReady': true, 'alerts.weekly': true,
}
const state = vi.hoisted(() => ({ options: {} as Record<string, unknown>, paths: [] as (string | null)[], reload: vi.fn() }))
const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    state.paths.push(path)
    return { data: null, loading: false, error: null, reload: state.reload, ...(path ? state.options : {}) }
  },
}))
vi.mock('../../lib/supabase', () => api)
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner' }) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { SetupQuestions } from './SetupQuestions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onView = vi.fn()

function plan(over: Partial<Approval> = {}): Approval {
  return {
    id: 'agent-plan', projectId: 'p1', kind: 'settings_setup', summary: 's', status: 'pending',
    target: { wish: 'Our blue', rows: [{ set: 'button.colour', what: 'Feedback button colour', was: 'auto', to: '#2b57c9', why: 'brand' }], notes: [] }, // mushi-mushi-allowlist: a person's own colour
    requestedBy: { keyPrefix: 'mushi_1', userId: 'u1', via: 'claude-code' }, approverUserId: null, decidedVia: null, reason: null, result: null,
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), decidedAt: null, ...over,
  }
}

function render(props: Partial<Parameters<typeof SetupQuestions>[0]> = {}) {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(SetupQuestions, {
      projectId: 'p1', appName: 'Paperboat', mayManage: true, offer: true, waiting: { plan: null, reload: vi.fn() }, onView, ...props,
    })))
  })
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(name))
const press = async (name: string) => {
  const b = button(name)
  expect(b, name).toBeTruthy()
  await act(async () => { b!.click() })
}
const title = () => host.querySelector('h4')?.textContent
const mains = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())
const answerAll = () => press('Choose all five for me')
const sent = () => api.apiFetchMutate.mock.calls.filter(([path]) => path === '/v1/admin/projects/p1/setup')

beforeEach(() => {
  localStorage.clear()
  onView.mockReset()
  state.reload.mockReset()
  state.paths = []
  state.options = { data: { settings: Object.entries(NOW).map(([id, now]) => ({ id, now })), alertChannels: [] } }
  api.apiFetch.mockReset().mockResolvedValue({ ok: true, data: { approvals: [] } })
  api.apiFetchMutate.mockReset().mockImplementation(async (_path: string, init: { body: string }) => ({
    ok: true,
    data: { status: 'waiting_for_the_person', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), plan: { id: 'mine', wish: JSON.parse(init.body).wish, rows: JSON.parse(init.body).changes.map((c: { set: string }) => ({ ...c, what: c.set, was: NOW[c.set] })), notes: ['No chat gets these alerts yet.'] } },
  }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('answering', () => {
  it('goes from question to question, draws the answer, moves the focus, and sends nothing', async () => {
    render()
    expect(title()).toBe('What should the button say?')
    expect(document.activeElement).toBe(document.body)
    await press('Need help?')
    expect(title()).toBe('Which colour?')
    expect(document.activeElement?.textContent).toBe('Which colour?')
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Not changed yet.')
    expect(host.querySelector('[data-testid="setup-outline"]')?.getAttribute('aria-label')).toContain('button \u201cNeed help?\u201d')
    expect(host.querySelector('[data-testid="setup-count"]')?.textContent).toBe('1')
    expect(host.textContent).toContain('At the end you see every change. Nothing changes until you press.')
    expect(mains()).toEqual([])
    expect(api.apiFetchMutate).not.toHaveBeenCalled()
  })

  it('goes back to an answered question with the answer still pressed, and keeps the answers over a reload', async () => {
    render()
    await press('Need help?')
    await press('Question 1: Words')
    expect(button('Need help?')?.getAttribute('aria-pressed')).toBe('true')
    act(() => root.unmount())
    root = createRoot(host)
    render()
    expect(title()).toBe('Which colour?')
    expect(document.activeElement).toBe(document.body)
  })

  it('"Choose the rest for me" keeps the answers given, and only a chosen answer carries a tick', async () => {
    render()
    expect(host.querySelector('.setup-tick')).toBeNull()
    await press('Need help?')
    await press('Choose the rest for me')
    expect(title()).toBe('Look at the changes')
    await press('Question 1: Words')
    expect(button('Need help?')?.querySelector('.setup-tick')).toBeTruthy()
    expect(host.querySelectorAll('.setup-tick')).toHaveLength(1)
    expect(button('Choose')).toBeUndefined()
  })

  it('drops a stored answer that is no answer any more', () => {
    localStorage.setItem('mushi:setup-answers:p1', JSON.stringify({ words: { pick: 'gone' }, colour: { pick: 'own', text: 'red;}' }, corner: null }))
    render()
    expect(title()).toBe('What should the button say?')
  })

  it('says where messages go, or that no chat is connected', async () => {
    render()
    await press('Question 5: Alerts')
    expect(host.querySelector('[data-testid="setup-alert-channels"]')?.textContent).toContain('No chat is connected')
    state.options = { data: { ...(state.options.data as object), alertChannels: ['Slack', 'Discord'] } }
    render()
    expect(host.querySelector('[data-testid="setup-alert-channels"]')?.textContent).toBe('Messages go to Slack and Discord.')
    // A server that does not say which chats are connected: no claim either way.
    state.options = { data: { settings: (state.options.data as { settings: unknown }).settings } }
    render()
    expect(host.querySelector('[data-testid="setup-alert-channels"]')).toBeNull()
    expect(host.querySelector('[data-testid="setup-outline"]')?.textContent).not.toContain('You connect')
  })
})

describe('the end', () => {
  it('sends only what differs, shows it before and after with the page\u2019s one filled button, then keeps the undo', async () => {
    render()
    await answerAll()
    expect(mains()).toEqual(['See the changes'])
    expect(onView).toHaveBeenLastCalledWith({ main: true, agentPlan: false })
    await press('See the changes')
    expect(JSON.parse(sent()[0]![1].body).changes.map((c: { set: string }) => c.set)).toEqual(['button.label', 'alerts.from', 'alerts.fixStarted'])
    expect(mains()).toEqual(['Change 3 settings'])
    expect(host.textContent).toContain('No chat gets these alerts yet.')
    expect(localStorage.getItem('mushi:setup-answers:p1')).not.toBeNull()

    const done = plan({ id: 'mine', status: 'approved', requestedBy: { keyPrefix: null, userId: null, via: null }, result: { rows: [{ set: 'button.label', what: 'Feedback button text', was: '', to: 'Report a problem', why: '', state: 'set' }] } })
    api.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { approval: done } })
    await press('Change 3 settings')
    expect(button('Undo')).toBeTruthy()
    expect(document.activeElement?.getAttribute('data-testid')).toBe('setup-waiting-plan')
    expect(onView).toHaveBeenLastCalledWith({ main: false, agentPlan: false })
    expect(localStorage.getItem('mushi:setup-answers:p1')).toBeNull()
  })

  it('answers that match today are "no change": no button to press and nothing sent', async () => {
    render()
    for (let i = 0; i < 5; i += 1) await press('Skip this')
    expect(title()).toBe('Nothing needs to change')
    expect(button('See the changes')).toBeUndefined()
    expect(onView).toHaveBeenLastCalledWith({ main: false, agentPlan: false })
  })

  it('a failure says so and keeps the answers', async () => {
    api.apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'APPROVALS_UNAVAILABLE', message: 'nothing was sent to the person' } })
    render()
    await answerAll()
    await press('See the changes')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Your answers are kept: try again.')
    await press('See the changes')
    expect(mains()).toEqual(['Change 3 settings'])
  })

  it('"Change nothing" leads back to the answers', async () => {
    render()
    await answerAll()
    await press('See the changes')
    api.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { id: 'mine', status: 'declined' } })
    await press('Change nothing')
    expect(host.textContent).toContain('Declined.')
    await press('Back to the questions')
    expect(title()).toBe('Look at the changes')
  })
})

describe('a plan that waits', () => {
  it('comes first, also after the app has checked in; the person may answer instead', async () => {
    render({ offer: false, waiting: { plan: plan(), reload: vi.fn() } })
    expect(host.textContent).toContain('Settings your agent suggests')
    expect(mains()).toEqual(['Change 1 setting'])
    expect(onView).toHaveBeenLastCalledWith({ main: true, agentPlan: true })
    await press('Answer five questions instead')
    await answerAll()
    expect(host.textContent).toContain('This takes the place of the plan that waits.')
    api.apiFetch.mockResolvedValue({ ok: true, data: { approvals: [plan()] } })
    await press('See the changes')
    expect(sent()).toHaveLength(1)
  })

  it('one that came while somebody answered is shown, not replaced', async () => {
    render()
    await answerAll()
    api.apiFetch.mockResolvedValue({ ok: true, data: { approvals: [plan({ projectId: 'other-app', id: 'x' }), plan()] } })
    await press('See the changes')
    expect(sent()).toHaveLength(0)
    expect(host.textContent).toContain('Our blue')
  })
})

describe('without the questions', () => {
  it('reading, a failed read and somebody who may not choose each say so', async () => {
    state.options = { data: null, loading: true }
    render()
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Reading your settings…')
    state.options = { data: null, error: 'x' }
    render()
    await press('Try again')
    expect(state.reload).toHaveBeenCalled()
    state.paths = []
    render({ mayManage: false })
    expect(host.textContent).toContain('An owner or admin of this app chooses')
    expect(state.paths.every((p) => p === null)).toBe(true)
  })

  it('an app that has checked in has none, but a check-in never closes them under somebody', () => {
    render({ offer: false })
    expect(host.textContent).toBe('')
    render({ offer: true })
    render({ offer: false })
    expect(title()).toBe('What should the button say?')
  })
})
