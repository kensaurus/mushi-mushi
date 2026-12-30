/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/PersonasPage.test.tsx
 * PURPOSE: /personas, the persona studio (ADR 0075, Plan 025 P3):
 *   - loading and a failed read (with Retry) each say so;
 *   - an app with no personas leads with the presets, and Add posts { preset };
 *   - the chosen persona shows who it is, its tests as dots, their time to first
 *     value, and a link that starts a test as it;
 *   - one button is filled at a time;
 *   - with room the list and the persona stand side by side; on a phone a persona
 *     has the page, with a way back, and leaving a changed form asks first;
 *   - Delete asks first and says past tests keep it;
 *   - a viewer sees the personas but no Add, Edit or Delete;
 *   - test-account controls show only to someone who can change them, and a
 *     new signing secret is shown once.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const PATH = `/v1/admin/projects/${P}/personas`
const mocks = vi.hoisted(() => ({
  page: null as unknown,
  reload: vi.fn(),
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  reply: null as unknown,
  wide: true,
}))
vi.mock('../lib/usePageData', () => ({ usePageData: (path: string | null) => (path === PATH ? mocks.page : { data: null, loading: false, error: null, reload: vi.fn() }) }))
vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), mocks.wide] }
})
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, opts: { method?: string; body?: string } = {}) => {
    mocks.calls.push({ path, method: opts.method ?? 'POST', body: opts.body ? JSON.parse(opts.body) : null })
    return mocks.reply ?? { ok: true, data: {} }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, helpExtra, children }: { title: string; strip?: ReactNode; helpExtra?: ReactNode; children?: ReactNode }) => createElement('div', null, createElement('h1', null, title), strip, createElement('div', { 'data-testid': 'help-extra' }, helpExtra), children) }))

import { PersonasPage } from './PersonasPage'
import type { Persona, PersonaPreset, PersonaRun, PersonasData } from '../lib/personas'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PRESETS: PersonaPreset[] = [
  {
    id: 'first_time',
    blurb: 'Has never heard of the app and arrives from a link.',
    name: 'First-time visitor',
    preset: 'first_time',
    goal: null,
    locale: 'en-US',
    device: 'desktop',
    expertise: 'new',
    accessibility: [],
    patienceSteps: 30,
    costCapUsd: 1,
    notes: null,
    brief: 'You are "First-time visitor".',
  },
  {
    id: 'japanese_user',
    blurb: 'Reads Japanese on a phone; English-only screens slow them down.',
    name: 'Japanese visitor',
    preset: 'japanese_user',
    goal: null,
    locale: 'ja-JP',
    device: 'mobile',
    expertise: 'casual',
    accessibility: [],
    patienceSteps: 30,
    costCapUsd: 1,
    notes: null,
    brief: 'You are "Japanese visitor".',
  },
]

const run = (over: Partial<PersonaRun>): PersonaRun => ({
  local_run_id: '20261120-090000-ab12',
  persona_id: 'p',
  status: 'done',
  started_at: '2026-11-20T09:00:00Z',
  finished_at: '2026-11-20T09:20:00Z',
  ttfv_seconds: 41,
  reached: 2,
  steps: 9,
  dry_run: false,
  counts: { sessions: 3 },
  ...over,
})

const JA: Persona = {
  id: '2000000f-0000-4000-8000-000000000001',
  name: 'Japanese visitor',
  preset: 'japanese_user',
  goal: 'find a lesson and start it',
  locale: 'ja-JP',
  device: 'mobile',
  expertise: 'casual',
  accessibility: ['reduced_motion'],
  patienceSteps: 30,
  costCapUsd: 1,
  notes: null,
  brief: 'You are "Japanese visitor". You use a few apps like this now and then.',
  plays: { id: '2000000f-0000-4000-8000-000000000001', name: 'Japanese visitor', brief: '', locale: 'ja-JP', device: 'mobile', needs: ['reduced_motion'], steps: 30 },
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  // Newest first: the sparkline draws them oldest first.
  runs: [run({ ttfv_seconds: 41 }), run({ local_run_id: '20261110-090000-cd34', started_at: '2026-11-10T09:00:00Z', ttfv_seconds: 95 })],
}

const DATA = (over: Partial<PersonasData> = {}): PersonasData => ({
  personas: [JA],
  presets: PRESETS,
  limit: 24,
  canEdit: true,
  testAccounts: { mode: 'off', hookUrl: null, hasSecret: false, canChange: true, canUseMushi: false },
  budget: { monthlyUsd: 20, spentUsd: 3.5, heldUsd: 1, resetsAt: '2026-12-01T00:00:00Z' },
  ...over,
})

const ready = (data: PersonasData) => ({ data, loading: false, error: null, errorCode: null, requestId: null, reload: mocks.reload })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.page = ready(DATA())
  mocks.reload.mockReset()
  mocks.calls = []
  mocks.reply = null
  mocks.wide = true
  Element.prototype.scrollIntoView ??= () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render() {
  act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/personas'] }, createElement(PersonasPage))))
}

const buttons = () => [...host.querySelectorAll('button')]
const rows = () => [...host.querySelectorAll('[data-testid="persona-row"]')]
const accounts = () => act(() => (host.querySelector('[data-testid="personas-accounts-line"]') as HTMLButtonElement).click())
const byText = (text: string) => buttons().find((b) => b.textContent?.trim() === text)
const byLabel = (label: string) => host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null

describe('the studio loads', () => {
  it('says it is loading', () => {
    mocks.page = { data: null, loading: true, error: null, reload: mocks.reload }
    render()
    expect(host.textContent).toContain('Loading test people…')
    expect(rows()).toHaveLength(0)
  })

  it('says a failed read failed, with Retry', () => {
    mocks.page = { data: null, loading: false, error: 'Internal error (INTERNAL_ERROR)', errorCode: 'INTERNAL_ERROR', requestId: null, reload: mocks.reload }
    render()
    expect(host.textContent).toContain("Couldn't load test people")
    act(() => byText('Retry')!.click())
    expect(mocks.reload).toHaveBeenCalledTimes(1)
  })
})

describe('an app with no personas', () => {
  it('leads with the presets, and Add posts the preset', async () => {
    mocks.page = ready(DATA({ personas: [] }))
    render()
    expect(host.querySelector('#persona-presets')!.textContent).toBe('Start from a preset')
    expect(host.querySelectorAll('[data-testid="persona-preset"]')).toHaveLength(2)
    expect(rows()).toHaveLength(0)
    expect(host.querySelector('[data-testid="personas-none"]')!.textContent).toContain('No test people yet')
    expect(host.querySelector('[data-testid="test-accounts"]')).not.toBeNull()
    mocks.reply = { ok: true, data: { persona: { ...JA, runs: [] } } }
    await act(async () => byLabel('Add Japanese visitor')!.click())
    expect(mocks.calls).toEqual([{ path: PATH, method: 'POST', body: { preset: 'japanese_user' } }])
    expect(host.textContent).toContain('Added Japanese visitor.')
    expect(mocks.reload).toHaveBeenCalled()
  })

  it("shows a failed Add in the server's words", async () => {
    mocks.page = ready(DATA({ personas: [] }))
    mocks.reply = { ok: false, error: { code: 'NAME_TAKEN', message: 'This app already has a persona called "Japanese visitor". Pick another name.' } }
    render()
    await act(async () => byLabel('Add Japanese visitor')!.click())
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Pick another name.')
  })
})

describe('the chosen persona', () => {
  it('shows who it is, its sparkline and its last result, and starts a test as it', () => {
    render()
    const card = host.querySelector('[data-testid="persona-detail"]')!
    expect(card.querySelector('h3')!.textContent).toBe('Japanese visitor')
    expect(card.querySelector('[data-testid="persona-avatar"]')!.getAttribute('aria-label')).toBe('Japanese visitor: phone, reads Japanese, reduced motion')
    expect(card.textContent).toContain('Gives up after ~30 steps')
    expect(card.textContent).toContain('At most $1 a test')
    expect(card.textContent).toContain('You are "Japanese visitor".')
    const history = card.querySelector('[data-testid="persona-history"]')!
    expect(history.textContent).toContain('Reached the goal 2 of 3 · 41 s to first value')
    expect(history.querySelector('svg[role="img"]')!.getAttribute('aria-label')).toBe('Time to first value over 2 tests, oldest to newest: 1 min 35 s, 41 s')
    expect(card.querySelector(`a[href="/first-user-test?persona=${JA.id}"]`)!.textContent).toBe('Test with this person')
    // The row beside it: its last test in short, the whole sentence on hover.
    expect(rows()[0]!.textContent).toContain('Goal 2 of 3')
    expect(rows()[0]!.querySelector('[title="Reached the goal 2 of 3 · 41 s to first value"]')).not.toBeNull()
    // The month's budget stands under the list.
    expect(host.querySelector('[data-testid="personas-budget"]')!.textContent).toBe('This month: $3.50 of $20 · $1 held by running tests')
    // Presets not used yet are offered behind New persona.
    expect(host.querySelector('[data-testid="persona-preset"]')).toBeNull()
    act(() => byText('Add a test person')!.click())
    expect([...host.querySelectorAll('[data-testid="persona-preset"] h4')].map((h) => h.textContent)).toEqual(['First-time visitor'])
  })

  it('draws a dot per visitor of each test, oldest first, and a dot per test in the list', () => {
    const runs = [
      run({ local_run_id: 'e', status: 'running', reached: null, ttfv_seconds: null, counts: null }),
      run({ local_run_id: 'd', reached: 3 }),
      run({ local_run_id: 'c', reached: 2 }),
      run({ local_run_id: 'b', reached: 0, ttfv_seconds: null }),
      run({ local_run_id: 'a', status: 'failed', reached: null, ttfv_seconds: null, counts: null }),
    ]
    mocks.page = ready(DATA({ personas: [{ ...JA, runs }] }))
    render()
    const ink = (dots: Iterable<Element>) => [...dots].map((d) => (/bg-fg/.test(d.className) ? 'reached' : /border-danger/.test(d.className) ? 'nobody' : /rounded-full/.test(d.className) ? 'missed' : d.querySelector('path') ? 'partly' : 'none'))
    const columns = [...host.querySelectorAll('[data-testid="persona-visitor-dots"] li')]
    expect(columns.map((c) => ink(c.querySelector('[aria-hidden]')!.children))).toEqual([['none'], ['nobody', 'nobody', 'nobody'], ['missed', 'reached', 'reached'], ['reached', 'reached', 'reached'], ['none']])
    expect(columns[2]!.textContent).toContain('Reached the goal 2 of 3')
    // Every dot in the picture has its word: a grey ring and a red one do not mean the same.
    expect([...host.querySelectorAll('[data-testid="persona-visitor-dots"] figcaption > span')].map((k) => k.textContent)).toEqual(['One dot per visitor', 'reached the goal', 'did not', 'nobody in that test did', 'no result'])
    const row = rows()[0]!.querySelector('[data-testid="persona-test-dots"]')!
    expect(ink(row.children)).toEqual(['none', 'nobody', 'partly', 'reached', 'none'])
    expect(row.getAttribute('aria-label')).toBe('1 of the last 5 tests reached the goal, 1 in part')
  })

  it('has one filled button at a time', () => {
    const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
    render()
    expect(filled()).toEqual(['Add a test person'])
    act(() => byText('Add a test person')!.click())
    expect(filled()).toEqual(['Make your own'])
    act(() => byText('Make your own')!.click())
    expect(filled()).toHaveLength(1)
    act(() => byText('Cancel')!.click())
    accounts()
    expect(filled()).toEqual(['Save'])
    mocks.page = ready(DATA({ limit: 1 }))
    act(() => (rows()[0]!.querySelector('a, button') as HTMLElement).click())
    expect(filled()).toEqual(['Test with this person'])
    mocks.page = ready(DATA({ personas: [] }))
    render()
    expect(filled()).toEqual(['Make your own'])
  })

  it('says when a persona has not been tested', () => {
    mocks.page = ready(DATA({ personas: [{ ...JA, runs: [] }], budget: null }))
    render()
    const history = host.querySelector('[data-testid="persona-history"]')!
    expect(history.textContent).toContain('No tests yet')
    expect(history.querySelector('svg[role="img"]')).toBeNull()
    expect(host.querySelector('[data-testid="personas-budget"]')!.textContent).toContain('Budget unknown')
  })

  it('opens the editor on Edit', () => {
    render()
    act(() => byLabel('Edit Japanese visitor')!.click())
    expect(host.querySelector('[data-testid="persona-editor"] h3')!.textContent).toBe('Edit Japanese visitor')
  })

  it('asks before Delete, says past tests keep it, then archives it', async () => {
    render()
    act(() => (host.querySelector('[data-testid="persona-more"]') as HTMLButtonElement).click())
    act(() => (host.querySelector('[data-testid="persona-delete"]') as HTMLButtonElement).click())
    expect(document.body.textContent).toContain('Past tests keep it')
    mocks.reply = { ok: true, data: { id: JA.id, archived: true } }
    await act(async () => (document.body.querySelector('button[data-primary]') as HTMLButtonElement).click())
    expect(mocks.calls).toEqual([{ path: `${PATH}/${JA.id}`, method: 'DELETE', body: null }])
    expect(host.textContent).toContain('Deleted Japanese visitor. Its past tests keep it.')
  })
})

describe('the help of the page', () => {
  it('links the docs page about test people (BL-363)', () => {
    render()
    expect(host.querySelector('[data-testid="help-extra"] a')!.getAttribute('href')).toMatch(/\/admin\/personas$/)
  })
})

describe('a viewer', () => {
  it('sees the personas but cannot add, edit or delete', () => {
    mocks.page = ready(DATA({ canEdit: false, testAccounts: { mode: 'hook', hookUrl: 'https://app.example/hook', hasSecret: true, canChange: false, canUseMushi: false } }))
    render()
    expect(rows()).toHaveLength(1)
    expect(byLabel('Edit Japanese visitor')).toBeNull()
    expect(host.querySelector('[data-testid="persona-more"]')).toBeNull()
    expect(byText('Add a test person')).toBeUndefined()
    expect(host.querySelector('[data-testid="persona-preset"]')).toBeNull()
    expect(host.textContent).toContain('You can look at this app, not change it.')
    // A test costs AI, so a viewer cannot start one either.
    expect(host.querySelector(`a[href="/first-user-test?persona=${JA.id}"]`)).toBeNull()
  })
})

describe('test accounts', () => {
  it('shows the setting but no controls to someone who cannot change it', () => {
    mocks.page = ready(DATA({ testAccounts: { mode: 'hook', hookUrl: 'https://app.example/hook', hasSecret: true, canChange: false, canUseMushi: false } }))
    render()
    accounts()
    const card = host.querySelector('[data-testid="test-accounts"]')!
    expect(card.querySelector('input[type="radio"]')).toBeNull()
    expect([...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save')).toBeUndefined()
    expect(card.textContent).toContain("On: through your app's hook (https://app.example/hook)")
    expect(card.textContent).toContain('Only an owner or admin of this app can change it.')
    // The hook contract is still there to read.
    expect(card.textContent).toContain('How the hook works')
  })

  it("offers Mushi's own sign-in only to an operator", () => {
    render()
    accounts()
    const modes = () => [...host.querySelectorAll<HTMLInputElement>('[data-testid="test-accounts"] input[type="radio"]')].map((r) => r.value)
    expect(modes()).toEqual(['off', 'hook'])
    mocks.page = ready(DATA({ testAccounts: { mode: 'off', hookUrl: null, hasSecret: false, canChange: true, canUseMushi: true } }))
    render()
    expect(modes()).toEqual(['off', 'hook', 'mushi'])
    expect(host.querySelector('[data-testid="test-accounts"]')!.textContent).toContain('Operators only')
  })

  it('turns the hook on and shows the signing secret once', async () => {
    render()
    accounts()
    const card = () => host.querySelector('[data-testid="test-accounts"]')!
    act(() => (card().querySelector('input[type="radio"][value="hook"]') as HTMLInputElement).click())
    const url = card().querySelector('input[type="url"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(url, 'https://app.example/hook')
      url.dispatchEvent(new Event('input', { bubbles: true }))
    })
    mocks.reply = { ok: true, data: { mode: 'hook', hookUrl: 'https://app.example/hook', hasSecret: true, secret: 'mtah_0123456789abcdef' } } // gitleaks:allow — fake hook signing secret for the one-time reveal test
    await act(async () => ([...card().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save') as HTMLButtonElement).click())
    expect(mocks.calls).toEqual([{ path: `/v1/admin/projects/${P}/test-accounts`, method: 'PUT', body: { mode: 'hook', hookUrl: 'https://app.example/hook' } }])
    expect(card().textContent).toContain('mtah_0123456789abcdef')
    expect(card().textContent).toContain('You won’t see it again')
    // It stays until it is copied, also when another persona is looked at in between.
    act(() => (rows()[0]!.querySelector('a, button') as HTMLElement).click())
    expect(host.querySelector('[data-testid="personas-accounts-line"]')!.textContent).toContain('Copy the new signing secret')
    accounts()
    expect(card().textContent).toContain('mtah_0123456789abcdef')
    act(() => ([...card().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'I copied it') as HTMLButtonElement).click())
    expect(card().textContent).not.toContain('mtah_0123456789abcdef')
  })
})

describe('on a phone', () => {
  it('shows the list first, then one persona with the page to itself and a way back', async () => {
    mocks.wide = false
    render()
    expect(host.querySelector('[data-testid="persona-detail"]')).toBeNull()
    expect(host.querySelector('[data-testid="personas-budget"]')!.textContent).toBe('This month: $3.50 of $20 · $1 held by running tests')
    act(() => (rows()[0]!.querySelector('button') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="persona-detail"] h3')!.textContent).toBe('Japanese visitor')
    expect(rows()[0]!.closest('[hidden]')).not.toBeNull()
    const back = host.querySelector('[data-testid="pane-back"]') as HTMLButtonElement
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
    expect(document.activeElement).toBe(back)
    act(() => back.click())
    expect(host.querySelector('[data-testid="persona-detail"]')).toBeNull()
    expect(document.activeElement).toBe(rows()[0]!.querySelector('button'))
  })

  it('steps to the next persona, but not while a form is open', () => {
    mocks.wide = false
    mocks.page = ready(DATA({ personas: [JA, { ...JA, id: '2000000f-0000-4000-8000-000000000002', name: 'Power user', preset: null }] }))
    render()
    act(() => (rows()[0]!.querySelector('button') as HTMLButtonElement).click())
    expect((byLabel('Previous test person') as HTMLButtonElement).disabled).toBe(true)
    act(() => byLabel('Next test person')!.click())
    expect(host.querySelector('[data-testid="persona-detail"] h3')!.textContent).toBe('Power user')
    act(() => byLabel('Edit Power user')!.click())
    expect(byLabel('Next test person')).toBeFalsy()
  })
})

describe('a form with something typed in it', () => {
  it('asks before another persona replaces it, and keeps it when the answer is no', async () => {
    const OTHER: Persona = { ...JA, id: '2000000f-0000-4000-8000-000000000002', name: 'Power user', preset: null }
    mocks.page = ready(DATA({ personas: [JA, OTHER] }))
    render()
    act(() => byLabel('Edit Japanese visitor')!.click())
    const name = host.querySelector('[data-testid="persona-editor"] input') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Tokyo visitor')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => (rows()[1]!.querySelector('a, button') as HTMLElement).click())
    expect(document.body.textContent).toContain('Leave without saving?')
    act(() => ([...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Cancel').at(-1) as HTMLButtonElement).click())
    expect((host.querySelector('[data-testid="persona-editor"] input') as HTMLInputElement).value).toBe('Tokyo visitor')
    act(() => (rows()[1]!.querySelector('a, button') as HTMLElement).click())
    await act(async () => (document.body.querySelector('button[data-primary]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="persona-detail"] h3')!.textContent).toBe('Power user')
  })
})
