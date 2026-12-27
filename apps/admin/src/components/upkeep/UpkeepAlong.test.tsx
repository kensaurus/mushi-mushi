/**
 * @vitest-environment jsdom
 */

/** Upkeep a person can take along with the app's fixes: one line, one press, on the merge queue (ADR 0161). */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ close: vi.fn(), apiFetch: vi.fn(), success: vi.fn(), error: vi.fn(), ask: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.close, apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }))

import { UpkeepAlong } from './UpkeepAlong'
import type { UpkeepOffer } from '../../lib/upkeep'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const COMMIT = 'abc1234' + 'd'.repeat(33)
const offer = (over: Partial<UpkeepOffer> = {}): UpkeepOffer => ({ projectId: 'p1', runId: 'r1', changes: 12, lines: 480, press: 'close', pullRequest: null, commit: COMMIT, jobOpen: false, ...over })

let host: HTMLDivElement
let root: Root
const done = vi.fn()
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.clearAllMocks()
  mocks.ask.mockResolvedValue('verified')
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = (offers: UpkeepOffer[] | undefined) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(UpkeepAlong, { offers, projectId: 'p1', ask: mocks.ask as never, onDone: done }))))
const button = () => host.querySelector<HTMLButtonElement>('button')!
const press = () => act(async () => button().click())

describe('UpkeepAlong', () => {
  it('shows nothing without an offer for this app, or from a server without upkeep', () => {
    render(undefined)
    expect(host.innerHTML).toBe('')
    render([offer({ projectId: 'other' })])
    expect(host.innerHTML).toBe('')
  })

  it('closes the run for the release and says when its pull request comes', async () => {
    mocks.close.mockResolvedValue({ ok: true, data: { how: 'release', changes: 12 } })
    render([offer()])
    expect(host.textContent).toContain('12 upkeep changes, 480 lines, up to abc1234')
    await press()
    expect(mocks.close).toHaveBeenCalledWith('/v1/admin/projects/p1/upkeep/close', { method: 'POST', body: JSON.stringify({ how: 'release', commit: COMMIT }) })
    expect(mocks.success).toHaveBeenCalledWith('The clean-up goes along', 'Its pull request opens within 10 minutes, then it waits in this queue. If it does not, Code clean-up says why.')
    expect(done).toHaveBeenCalled()
  })

  it('queues a pull request that is open already, with the check of the person', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { queued: 1, skipped: [] } })
    render([offer({ press: 'queue', pullRequest: 7 })])
    expect(host.textContent).toContain('#7')
    await press()
    expect(mocks.apiFetch.mock.calls[0]![0]).toBe('/v1/admin/merge-queue')
    expect(JSON.parse(mocks.apiFetch.mock.calls[0]![1].body)).toMatchObject({ fixIds: ['r1'], commits: { r1: COMMIT }, personProof: true })
    expect(mocks.close).not.toHaveBeenCalled()
    expect(done).toHaveBeenCalled()
  })

  it('does nothing when the person cancels the check', async () => {
    mocks.ask.mockResolvedValue('cancelled')
    render([offer({ press: 'queue', pullRequest: 7 })])
    await press()
    expect(mocks.apiFetch).not.toHaveBeenCalled()
  })

  it('says why it was not queued', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { queued: 0, skipped: [{ fixId: 'r1', reason: 'It is a draft.' }] } })
    render([offer({ press: 'queue', pullRequest: 7 })])
    await press()
    expect(mocks.error).toHaveBeenCalledWith('The clean-up was not taken along', 'It is a draft.')
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('says why it was not closed, in the words of the server', async () => {
    mocks.close.mockResolvedValue({ ok: false, error: { code: 'JOB_OPEN', message: 'A job is open. Stop it first.' } })
    render([offer()])
    await press()
    expect(mocks.error).toHaveBeenCalledWith('The clean-up was not taken along', 'A job is open. Stop it first.')
  })

  it('waits while somebody works on a job, and links to the page', () => {
    render([offer({ jobOpen: true })])
    expect(button().disabled).toBe(true)
    expect(host.textContent).toContain('A job is open')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/health?view=upkeep')
  })
})
