/**
 * @vitest-environment jsdom
 */

/**
 * The Fixes queue's andon (ADR 0092, plan B4): one line per cause (why, how many, since when),
 * stopped and held, with one decision per cause, "Pause …" for that cause and "Pause all fixes".
 * A pause keeps every switch already on (the PUT takes all four flags). Nothing when nothing is
 * held or stopped. The block must read.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: state.apiFetch, apiFetchMutate: state.apiFetchMutate }))

import { FixStopsAndon, heldCheckLabel, stopCauseLabel, switchesWith, switchForStopCause } from './FixStopsAndon'
import { comprehensionProblems } from '../../lib/comprehension'
import { ToastProvider } from '../../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PID = '11111111-1111-4111-8111-111111111111'
const SWITCHES = { fix: false, dispatch: false, merge: false, llm: true, reason: 'owner paused AI calls', updatedAt: '2026-12-01T00:00:00Z' }
const SAFETY = {
  canManage: true,
  switches: { project: SWITCHES, platform: { ...SWITCHES, llm: false } },
  stops: [
    { id: 's1', scope: 'project', cause: 'regressions', message: 'm', tripped_at: '2026-12-05T08:00:00Z', reset_at: null, reset_reason: null },
    { id: 's2', scope: 'cloud', cause: 'regressions', message: 'm', tripped_at: '2026-12-06T08:00:00Z', reset_at: null, reset_reason: null },
    { id: 's0', scope: 'project', cause: 'regressions', message: 'm', tripped_at: '2026-11-01T08:00:00Z', reset_at: '2026-11-02T08:00:00Z', reset_reason: 'fixed' },
  ],
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  state.apiFetch.mockReset()
  state.apiFetch.mockResolvedValue({ ok: false, error: { message: 'no' } })
  state.apiFetchMutate.mockReset()
  state.apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

type Props = Parameters<typeof FixStopsAndon>[0]
const render = async (props: Partial<Props>) => {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(FixStopsAndon, { stops: null, now: new Date('2026-12-08T12:00:00Z'), ...props }))))
  })
}

const STOPS = [
  { cause: 'regressions', count: 2, since: '2026-12-05T08:00:00Z' },
  { cause: 'spend_spike', count: 1, since: '2026-12-07T10:00:00Z' },
]
const HELD = [{ check: 'screens', count: 3, since: '2026-12-06T09:00:00Z', reportId: 'r-1' }]

const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

function typeInto(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function submitDialog(reason?: string) {
  const input = document.body.querySelector('[role="dialog"] input') as HTMLInputElement
  if (reason !== undefined) act(() => typeInto(input, reason))
  await act(async () => {
    input.form!.requestSubmit()
  })
}

describe('FixStopsAndon', () => {
  it('names each cause with its count and since when, and links to where reset lives', async () => {
    await render({ stops: STOPS })
    const rows = Array.from(container.querySelectorAll('[data-testid="fix-stops-andon-row"]')).map((r) => r.textContent)
    expect(rows[0]).toContain('Merged fixes broke things')
    expect(rows[0]).toContain('2 stops')
    expect(rows[0]).toContain('since ')
    expect(rows[1]).toContain('AI spend jumped far above usual')
    expect(rows[1]).toContain('1 stop')
    const links = Array.from(container.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/health?view=safety'])
    expect(container.querySelector('[data-status-word="blocks"]')).not.toBeNull()
    // Codes never show.
    expect(container.textContent).not.toMatch(/regressions|spend_spike/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('keeps the place of the controls, unseen, until the switches are read, and takes it back from a viewer', async () => {
    let answer!: (r: unknown) => void
    state.apiFetch.mockReturnValue(new Promise((done) => (answer = done)))
    await render({ stops: STOPS, projectId: PID })
    const all = q('fix-stops-andon-stop-all')!
    expect(all.closest('[class*="invisible"]')).not.toBeNull()
    expect(container.querySelector('ul')!.className).toContain('[&_button]:invisible')
    // The way to Safety stops is there from the start.
    expect(q('fix-stops-andon-link')!.className).not.toContain('invisible')
    await act(async () => answer({ ok: true, data: { ...SAFETY, canManage: false } }))
    expect(q('fix-stops-andon-stop-all')).toBeNull()
    expect(container.querySelector('[class*="invisible"]')).toBeNull()
  })

  it('groups held fixes by the check that failed, with a held mark and the oldest one to open', async () => {
    await render({ held: HELD, projectId: PID })
    const row = q('fix-stops-andon-held-row')!
    expect(row.textContent).toContain('Screens got worse')
    expect(row.textContent).toContain('3 held')
    expect(row.querySelector('[data-status="waiting"]')).not.toBeNull()
    expect(q('fix-stops-andon-open-screens')!.getAttribute('href')).toContain('/reports/r-1')
    // Held only: needs you, not a red stop, and no link to Safety stops.
    expect(container.querySelector('[data-status-word="needs_you"]')).not.toBeNull()
    expect(q('fix-stops-andon-link')).toBeNull()
    expect(container.textContent).not.toMatch(/screens\b/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('shows no change buttons to a person who may not change the switches', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: { ...SAFETY, canManage: false } })
    await render({ stops: STOPS, held: HELD, projectId: PID })
    expect(state.apiFetch).toHaveBeenCalledWith(`/v1/admin/projects/${PID}/safety`)
    expect(q('fix-stops-andon-stop-all')).toBeNull()
    expect(q('fix-stops-andon-pause-regressions')).toBeNull()
    expect(q('fix-stops-andon-reset-regressions')).toBeNull()
    expect(q('fix-stops-andon-open-screens')).not.toBeNull()
  })

  it('says one stopped worker, not that every fix is paused', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: { ...SAFETY, stops: [{ ...SAFETY.stops[0]!, scope: 'lane:app', cause: 'failure_streak', message: 'Local lane "my-app" failed 8 times in a row, so Mushi paused that lane.' }] } })
    await render({ stops: [{ cause: 'failure_streak', count: 1, since: '2026-12-05T08:00:00Z' }], projectId: PID })
    expect(container.querySelector('h2')!.textContent).toContain('Your worker my-app is paused')
    expect(container.textContent).not.toContain('Automatic fixes are paused')
  })

  it('leads with Reset beside the heading when one cause stopped fixes, once', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    await render({ stops: STOPS.slice(0, 1), held: HELD, projectId: PID })
    const resets = container.querySelectorAll('[data-testid^="fix-stops-andon-reset"]')
    expect(resets).toHaveLength(1)
    expect(resets[0]!.closest('h2')).not.toBeNull()
    expect(resets[0]!.getAttribute('data-button-strength')).toBe('main')
  })

  it('with two causes each row has its own outlined Reset, and no pause is red while fixes are paused', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: { ...SAFETY, stops: [...SAFETY.stops, { ...SAFETY.stops[0]!, id: 's3', cause: 'spend_spike' }] } })
    await render({ stops: STOPS, held: HELD, projectId: PID })
    const resets = Array.from(container.querySelectorAll('[data-testid^="fix-stops-andon-reset"]'))
    expect(resets.map((b) => [b.closest('li') != null, b.getAttribute('data-button-strength')])).toEqual([[true, 'second'], [true, 'second']])
    const pauses = Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="fix-stops-andon-pause"], [data-testid="fix-stops-andon-stop-all"]')).filter((b) => b.tagName === 'BUTTON')
    expect(pauses.length).toBeGreaterThan(1)
    expect(pauses.map((b) => b.getAttribute('data-button-kind'))).toEqual(pauses.map(() => 'quiet'))
  })

  it('pauses one cause with a reason, keeping a switch the owner already paused', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    const onChanged = vi.fn()
    await render({ stops: STOPS, held: HELD, projectId: PID, onChanged })
    expect(q('fix-stops-andon-pause-regressions')!.textContent).toContain('Pause merges')
    expect(q('fix-stops-andon-pause-spend_spike')!.textContent).toContain('Pause coding agents')
    expect(q('fix-stops-andon-pause-held-screens')!.textContent).toContain('Pause new fixes')
    act(() => q('fix-stops-andon-pause-regressions')!.click())
    await submitDialog()
    expect(state.apiFetchMutate).toHaveBeenCalledTimes(1)
    const [url, init] = state.apiFetchMutate.mock.calls[0]!
    expect(url).toBe(`/v1/admin/projects/${PID}/safety/switches`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ dispatch: false, fix: false, merge: true, llm: true, reason: 'Paused from the Fixes queue: Merged fixes broke things.' })
    expect(onChanged).toHaveBeenCalled()
  })

  it('asks before "Pause all fixes", then turns on new fixes, coding agents and merges only', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    await render({ stops: STOPS, projectId: PID })
    act(() => q('fix-stops-andon-stop-all')!.click())
    // The confirm dialog first: nothing is sent yet.
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Pause all fixes for this app?')
    expect(state.apiFetchMutate).not.toHaveBeenCalled()
    await submitDialog('Too many regressions this week')
    const [, init] = state.apiFetchMutate.mock.calls[0]!
    expect(JSON.parse(init.body)).toEqual({ dispatch: true, fix: true, merge: true, llm: true, reason: 'Too many regressions this week' })
  })

  it('refuses a pause without a reason', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    await render({ stops: STOPS, projectId: PID })
    act(() => q('fix-stops-andon-stop-all')!.click())
    await submitDialog('no')
    expect(state.apiFetchMutate).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain('at least 5 characters')
  })

  it('resets every open stop of a cause with the person’s reason', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    await render({ stops: STOPS, projectId: PID })
    act(() => q('fix-stops-andon-reset-regressions')!.click())
    await submitDialog('The CI runner is fixed now')
    expect(state.apiFetchMutate.mock.calls.map((c) => c[0])).toEqual([
      `/v1/admin/projects/${PID}/safety/stops/s1/reset`,
      `/v1/admin/projects/${PID}/safety/stops/s2/reset`,
    ])
    expect(JSON.parse(state.apiFetchMutate.mock.calls[0]![1].body)).toEqual({ reason: 'The CI runner is fixed now' })
    // spend_spike has no open stop in the read: no reset button for it.
    expect(q('fix-stops-andon-reset-spend_spike')).toBeNull()
  })

  // 2026-12-24: the first stop was reset, the second refused, and the page said "Not saved".
  it('a second reset that is refused: says how many were reset', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    state.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: {} }).mockResolvedValueOnce({ ok: false, error: { message: 'The audit log did not answer.' } })
    await render({ stops: STOPS, projectId: PID })
    act(() => q('fix-stops-andon-reset-regressions')!.click())
    await submitDialog('The CI runner is fixed now')
    expect(document.body.textContent).toContain('Reset 1 of 2 stops')
    expect(document.body.textContent).toContain('The audit log did not answer. 1 more is still on.')
    expect(document.body.textContent).not.toContain('Not saved')
    // The dialog stays with the reason, for the one stop that is still on.
    expect((document.body.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe('The CI runner is fixed now')
    state.apiFetchMutate.mockClear()
    state.apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
    await submitDialog()
    expect(state.apiFetchMutate.mock.calls.map((c) => c[0])).toEqual([`/v1/admin/projects/${PID}/safety/stops/s2/reset`])
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  // Found by pressing every button with each save refused, 2027-01-01: the dialog closed and the reason was gone.
  it('a refused reset says why and keeps the dialog with the typed reason', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    state.apiFetchMutate.mockResolvedValue({ ok: false, error: { message: 'The audit log did not answer.' } })
    await render({ stops: STOPS, projectId: PID })
    act(() => q('fix-stops-andon-reset-regressions')!.click())
    await submitDialog('The CI runner is fixed now')
    expect(document.body.textContent).toContain('The audit log did not answer.')
    expect((document.body.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe('The CI runner is fixed now')
  })

  it('shows one pause control per switch when several causes share it', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: SAFETY })
    await render({
      stops: [...STOPS, { cause: 'failure_streak', count: 1, since: '2026-12-07T11:00:00Z' }],
      held: [...HELD, { check: 'journey', count: 1, since: '2026-12-07T09:00:00Z', reportId: 'r-2' }],
      projectId: PID,
    })
    const labels = Array.from(document.body.querySelectorAll('[data-testid^="fix-stops-andon-pause-"]')).map((b) => b.textContent!.trim())
    expect(labels.filter((t) => t.includes('Pause new fixes'))).toHaveLength(1)
    expect(labels.filter((t) => t.includes('Pause coding agents'))).toHaveLength(1)
    expect(q('fix-stops-andon-pause-spend_spike')).not.toBeNull()
    expect(q('fix-stops-andon-pause-failure_streak')).toBeNull()
    expect(q('fix-stops-andon-pause-held-screens')).not.toBeNull()
    expect(q('fix-stops-andon-pause-held-journey')).toBeNull()
  })

  it('says a cause is already paused instead of offering the button', async () => {
    state.apiFetch.mockResolvedValue({ ok: true, data: { ...SAFETY, switches: { ...SAFETY.switches, project: { ...SWITCHES, merge: true, fix: true, dispatch: true } } } })
    await render({ stops: STOPS, projectId: PID })
    expect(q('fix-stops-andon-pause-regressions')).toBeNull()
    expect(q('fix-stops-andon-pause-regressions-paused')!.textContent).toBe('Merges paused')
    expect(q('fix-stops-andon-pause-regressions-paused')!.querySelector('[data-status="cancelled"]')).not.toBeNull()
    expect(q('fix-stops-andon-stop-all')).toBeNull()
    expect(q('fix-stops-andon-all-paused')!.textContent).toBe('All fixes paused')
  })

  it('draws nothing with nothing held or stopped, and reads nothing', async () => {
    await render({ stops: [], held: [], projectId: PID })
    expect(q('fix-stops-andon')).toBeNull()
    await render({ stops: null, held: null, projectId: PID })
    expect(q('fix-stops-andon')).toBeNull()
    expect(state.apiFetch).not.toHaveBeenCalled()
  })

  it('has plain fallbacks for a cause or check it does not know', () => {
    expect(stopCauseLabel('something_new')).toBe('Paused for safety')
    expect(heldCheckLabel('something_new')).toBe('Held by the quality gate')
    expect(switchForStopCause('something_new')).toBe('dispatch')
  })

  it('never turns a switch off when it builds the body', () => {
    const all = { dispatch: true, fix: true, merge: true, llm: true, reason: null, updatedAt: null }
    expect(switchesWith(all, ['merge'], 'why not')).toEqual({ dispatch: true, fix: true, merge: true, llm: true, reason: 'why not' })
  })
})

// Review, 2026-12-27: a green "Fixes are not paused" stood over fixes that were paused.
describe('the line when nothing is stopped or held', () => {
  const OFF = { dispatch: false, fix: false, merge: false, llm: false, reason: null, updatedAt: null }
  const read = (over: object) => ({ ok: true, data: { canManage: true, switches: { project: OFF, platform: OFF }, stops: [], ...over } })
  const line = () => q('fix-pause-line')?.textContent ?? ''
  const show = (over: object) => {
    state.apiFetch.mockResolvedValue(read(over))
    return render({ stops: null, quiet: true, projectId: PID })
  }

  it('says fixes are not paused only when nothing pauses them, with the way to pause them', async () => {
    await show({})
    expect(line()).toContain('Fixes are not paused')
    expect(q('fix-stops-andon-stop-all')).not.toBeNull()
  })

  it.each([
    ['a pause for every app', { switches: { project: OFF, platform: { ...OFF, fix: true } } }, 'Paused by Mushi Mushi for every app: coding agents'],
    ['an open safety stop the queue could not list', { stops: SAFETY.stops }, 'Automatic fixes are paused by a safety stop'],
    ['one switch of this app', { switches: { project: { ...OFF, llm: true }, platform: OFF } }, 'Paused: AI calls'],
    ['every fix switch of this app', { switches: { project: { ...OFF, dispatch: true, fix: true, merge: true }, platform: OFF } }, 'All fixes are paused'],
  ])('says %s', async (_name, over, words) => {
    await show(over)
    expect(line()).toContain(words)
    expect(line()).not.toContain('not paused')
  })

  // While something is paused, pressing Fix starts nothing.
  it('says what starts a fix only while nothing is paused', async () => {
    const answers = (over: object) => state.apiFetch.mockImplementation(async (path: string) => (path.endsWith('/autofix') ? { ok: true, data: { autofix_mode: 'on_request', can_toggle: true } } : read(over)))
    answers({})
    await render({ stops: null, quiet: true, projectId: PID })
    expect(line()).toContain('Fixes are not paused' + 'A fix starts when you press Fix. Change')
    answers({ switches: { project: { ...OFF, dispatch: true, fix: true, merge: true }, platform: OFF } })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(line()).toContain('All fixes are paused')
    expect(line()).not.toContain('press Fix')
  })

  // Newcomer test, 2026-12-28: a member read "Fixes are not paused" and looked for the switch.
  it.each([
    ['nothing is paused', {}, 'Fixes are not paused' + 'An owner or admin can pause them.'],
    ['one switch is on', { switches: { project: { ...OFF, llm: true }, platform: OFF } }, 'Paused: AI calls' + 'An owner or admin can turn them back on.'],
    ['a safety stop is open', { stops: SAFETY.stops }, 'Automatic fixes are paused by a safety stop' + 'An owner or admin can reset it.'],
    ['Mushi Mushi paused every app', { switches: { project: OFF, platform: { ...OFF, fix: true } } }, 'Paused by Mushi Mushi for every app: coding agents'],
  ])('says who can to a person who may not: %s', async (_name, over, words) => {
    await show({ canManage: false, ...over })
    expect(q('fix-pause-line')!.textContent).toBe(words)
    expect(q('fix-pause-line')!.querySelector('button, a')).toBeNull()
  })

  it('says it to nobody who has the button', async () => {
    await show({})
    expect(q('fix-pause-who')).toBeNull()
  })

  const pauseAllNow = async () => {
    act(() => q('fix-stops-andon-stop-all')!.click())
    await submitDialog('Stop for today')
  }

  // REGRESSION (review, 2026-12-27): the four switches were sent from the page's first read, which undid a colleague's pause.
  it('keeps a pause someone else made while this page was open', async () => {
    await show({})
    state.apiFetch.mockResolvedValue(read({ switches: { project: { ...OFF, llm: true }, platform: OFF } }))
    await pauseAllNow()
    const [path, init] = state.apiFetchMutate.mock.calls[0]!
    expect(path).toContain('/switches')
    expect(JSON.parse(init.body)).toMatchObject({ dispatch: true, fix: true, merge: true, llm: true })
  })

  it('changes nothing when what is paused now cannot be read', async () => {
    await show({})
    state.apiFetch.mockResolvedValue({ ok: false, error: { message: 'no' } })
    await pauseAllNow()
    expect(state.apiFetchMutate).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('nothing was changed')
  })

  it('reads again when the person comes back to the page', async () => {
    await show({})
    state.apiFetch.mockResolvedValue(read({ switches: { project: { ...OFF, dispatch: true, fix: true, merge: true }, platform: OFF } }))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(line()).toContain('All fixes are paused')
  })

  it('says nothing when the switches could not be read', async () => {
    await render({ stops: null, quiet: true, projectId: PID })
    expect(q('fix-pause-line')).toBeNull()
  })
})
