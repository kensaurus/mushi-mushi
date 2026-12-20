/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/lib/useWhoPays.test.tsx
 * PURPOSE: "Who pays" (#1417), the real hook with the real field: nothing is
 *          read before the dialog opens, and a fix never starts with an
 *          unknown payer (loading, a failed read, an answer for another repo).
 */

import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch }))

import { useWhoPays, type WhoPays } from './useWhoPays'
import { WhoPaysField } from '../components/fixes/WhoPaysField'

type Props = Parameters<typeof useWhoPays>[0]
const ACCOUNTS = [{ id: 'k1', label: 'First', remaining: 80 }, { id: 'k2', label: 'Second', remaining: null }]
const answer = (over: Record<string, unknown> = {}) => ({ ok: true, data: { cursor: true, accounts: ACCOUNTS, auto: true, note: null, ...over } })
const OPEN: Props = { open: true, projectId: 'p1', agent: 'project' }

let host: HTMLDivElement
let root: Root
let who: WhoPays
function Probe(props: Props) {
  who = useWhoPays(props)
  return createElement(WhoPaysField, { who })
}
const show = (props: Props) => act(async () => root.render(createElement(MemoryRouter, null, createElement(Probe, props))))
const select = () => host.querySelector('select')
const labels = () => [...(select()?.options ?? [])].map((o) => o.textContent)
const choose = (value: string) =>
  act(async () => {
    select()!.value = value
    select()!.dispatchEvent(new Event('change', { bubbles: true }))
  })

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  apiFetch.mockReset().mockResolvedValue(answer())
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('useWhoPays', () => {
  it('reads nothing until the dialog opens, then again on every opening', async () => {
    await show({ ...OPEN, open: false })
    expect(apiFetch).not.toHaveBeenCalled()
    await show(OPEN)
    await choose('k2')
    await show({ ...OPEN, open: false })
    await show(OPEN)
    expect(apiFetch).toHaveBeenCalledTimes(2)
    expect(apiFetch.mock.calls[0]).toEqual(['/v1/admin/projects/p1/cursor-payers?agent=project', { cache: 'no-store', userRetry: false }])
    expect(select()!.value).toBe('auto')
  })

  // user-walk 2026-12-07: "Mushi Mushi picks" never said who.
  it('names the account Mushi Mushi picks now, and what happens when it is out of usage', async () => {
    apiFetch.mockResolvedValue(answer({ pick: { id: 'k1', label: 'First', remaining: 80 }, model: 'grok-4.7?reasoning_effort=xhigh' }))
    await show(OPEN)
    expect(document.body.textContent).toContain('Mushi Mushi picks First now (80% left). If it is out of usage when the fix starts, the next account takes over.')
  })

  it('starts on "Mushi Mushi picks" and sends the account a person chooses', async () => {
    await show(OPEN)
    expect(labels()).toEqual(['Mushi Mushi picks', '80% left · First', 'Second'])
    expect(who).toMatchObject({ ready: true, value: 'auto', cursorKeyId: undefined })
    await choose('k2')
    expect(who).toMatchObject({ ready: true, cursorKeyId: 'k2' })
    expect(host.textContent).toContain('Only this account is billed.')
  })

  it('is not ready while the answer loads', async () => {
    let answerNow: (v: unknown) => void = () => {}
    apiFetch.mockReturnValue(new Promise((r) => { answerNow = r }))
    await show(OPEN)
    expect(who.ready).toBe(false)
    expect(host.textContent).toBe('Checking who pays…')
    await act(async () => answerNow(answer()))
    expect(who.ready).toBe(true)
  })

  it('is not ready after a failed read, and Try again reads it again', async () => {
    apiFetch.mockResolvedValueOnce({ ok: false, error: { message: 'Mushi could not read the Cursor accounts. Try again.' } })
    await show(OPEN)
    expect(who.ready).toBe(false)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not read')
    await act(async () => host.querySelector('button')!.click())
    expect(apiFetch.mock.calls[1][1]).toMatchObject({ userRetry: true })
    expect(who.ready).toBe(true)
  })

  it("never uses one repo's answer for another", async () => {
    await show({ ...OPEN, targetRepoId: 'front' })
    expect(who.ready).toBe(true)
    let answerNow: (v: unknown) => void = () => {}
    apiFetch.mockReturnValue(new Promise((r) => { answerNow = r }))
    await show({ ...OPEN, targetRepoId: 'back' })
    expect(apiFetch.mock.calls[1][0]).toContain('&targetRepoId=back')
    expect(who.ready).toBe(false)
    await act(async () => answerNow(answer({ accounts: [ACCOUNTS[0]] })))
    expect(labels()).toEqual(['Mushi Mushi picks', '80% left · First'])
  })

  it("asks when the account it should start with can't pay, and never falls back by itself", async () => {
    await show({ ...OPEN, startWith: 'k2' })
    expect(who).toMatchObject({ ready: true, cursorKeyId: 'k2' })
    await show({ ...OPEN, startWith: 'gone' })
    expect(who).toMatchObject({ ready: false, value: '', cursorKeyId: undefined })
    expect(host.textContent).toContain("The account you used can't pay for this fix now.")
    await choose('auto')
    expect(who).toMatchObject({ ready: true, cursorKeyId: undefined })
  })

  it('says why there is nothing to choose: ready when another key pays, blocked when none does', async () => {
    apiFetch.mockResolvedValue(answer({ accounts: [], note: "This app's Cursor key from Integrations pays." }))
    await show(OPEN)
    expect([who.ready, select(), host.textContent]).toEqual([true, null, "This app's Cursor key from Integrations pays."])
    apiFetch.mockResolvedValue(answer({ accounts: [], auto: false, note: 'No Cursor account is saved for this app.' }))
    await show({ ...OPEN, projectId: 'p2' })
    expect([who.ready, host.querySelector('[role="alert"]')?.textContent]).toEqual([false, 'No Cursor account is saved for this app. Open Settings, AI keys'])
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=byok')
  })

  it('shows nothing when the fix does not run on Cursor', async () => {
    apiFetch.mockResolvedValue(answer({ cursor: false, accounts: [] }))
    await show(OPEN)
    expect([who.ready, host.textContent]).toEqual([true, ''])
    apiFetch.mockClear()
    await show({ ...OPEN, agent: 'other' })
    expect([who.ready, host.textContent, apiFetch.mock.calls.length]).toEqual([true, '', 0])
    await show({ ...OPEN, projectId: null })
    expect([who.ready, host.textContent, apiFetch.mock.calls.length]).toEqual([true, '', 0])
  })

  // console-design 2026-12-07: a server older than its console must not block every fix.
  it('an older server without the route: no field, and the fix can start as before', async () => {
    for (const error of [{ code: 'HTTP_ERROR', message: '404: 404 Not Found' }, { code: 'NOT_FOUND', message: 'No such route.' }]) {
      apiFetch.mockResolvedValue({ ok: false, error })
      await show({ ...OPEN, projectId: error.code })
      expect([who.ready, who.cursorKeyId, host.textContent]).toEqual([true, undefined, ''])
    }
    for (const error of [{ code: 'PROJECT_NOT_FOUND', message: 'Project not found' }, { code: 'HTTP_ERROR', message: '503: down' }, { code: 'TIMEOUT', message: 'slow' }]) {
      apiFetch.mockResolvedValue({ ok: false, error })
      await show({ ...OPEN, projectId: error.message })
      expect([who.state, who.ready]).toEqual(['error', false])
    }
  })

  it("keeps the app's Integrations key when it paid before, and asks when it can't any more", async () => {
    apiFetch.mockResolvedValue(answer({ accounts: [{ id: 'integrations', label: "This app's Cursor connection", remaining: null }, ...ACCOUNTS] }))
    await show({ ...OPEN, startWith: 'integrations' })
    expect(who).toMatchObject({ ready: true, value: 'integrations', cursorKeyId: 'integrations' })
    apiFetch.mockResolvedValue(answer())
    await show({ ...OPEN, projectId: 'p2', startWith: 'integrations' })
    expect(who).toMatchObject({ ready: false, value: '', cursorKeyId: undefined })
  })

  it('says how many fixes one account pays for', async () => {
    function Many() {
      who = useWhoPays(OPEN)
      return createElement(WhoPaysField, { who, count: 7 })
    }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Many))))
    await choose('k1')
    expect(host.textContent).toContain("Only this account is billed, for all 7. If it runs out, the fixes it can't pay for stop and ask you.")
  })

  it('numbers accounts with the same name', async () => {
    apiFetch.mockResolvedValue(answer({ accounts: ACCOUNTS.map((a) => ({ ...a, label: 'Cursor account' })) }))
    await show(OPEN)
    expect(labels()).toEqual(['Mushi Mushi picks', '80% left · Cursor account (1)', 'Cursor account (2)'])
  })
})
