/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/reports/ReportsFileIssue.picture.test.tsx
 * PURPOSE: A report with a picture (docs/execplans/console-on-the-phone.md, item 8): chosen in the form
 *          or shared from the phone. The person sees it, chooses the app, writes a line and presses
 *          Send; nothing leaves before. A picture we can't take says why.
 */
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const calls: Array<{ path: string; body: Record<string, unknown> }> = []
const state = vi.hoisted(() => ({ reply: {} as unknown, directory: {} as unknown, taken: [] as Array<File | null> }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: async (path: string, init?: { body?: string }) => {
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : {} })
    return state.reply
  },
}))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path === '/v1/admin/workspace/projects' ? state.directory : { lanes: [], hosts: [] }, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../../lib/sharedFile', () => ({ takeShared: async () => state.taken.shift() ?? null }))

import { useSharedPicture } from '../../lib/useSharedPicture'
import { ReportsFileIssue } from './ReportsFileIssue'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let box: HTMLDivElement
let root: Root

function Page() {
  const [shared] = useSharedPicture()
  const [, again] = useState(0)
  return createElement('div', null,
    createElement('output', null, useLocation().search),
    shared ? createElement(ReportsFileIssue, { projectId: null, projectName: null, shared, onClose: () => {}, onFiled: () => again((n) => n + 1) }) : null)
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
async function open(at: string) {
  act(() => root.render(createElement(MemoryRouter, { key: at, initialEntries: [at] }, createElement(Page))))
  await settle()
}
async function openForm(projectId: string | null) {
  act(() => root.render(createElement(MemoryRouter, null, createElement(ReportsFileIssue, { projectId, projectName: 'Shop', onClose: () => {}, onFiled: () => {} }))))
  await settle()
}
function field(label: string) {
  return [...box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')].find((el) => el.labels?.[0]?.textContent?.includes(label))!
}
function type(label: string, value: string) {
  const el = field(label)
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
const send = () => box.querySelector<HTMLButtonElement>('[data-testid="mushi-reports-file-issue-send"]')
const shown = () => box.querySelector<HTMLImageElement>('[data-testid="mushi-reports-file-issue-picture"]')
async function choose(file: File) {
  const input = box.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}
const png = (name = 'shot.png') => new File(['abc'], name, { type: 'image/png' })

beforeEach(() => {
  calls.length = 0
  state.reply = { ok: true, data: { reportId: 'r-new' } }
  state.taken = []
  state.directory = {
    teams: [{ id: 't1', role: 'member' }, { id: 't2', role: 'viewer' }],
    projects: [{ id: B, name: 'Shop', organizationId: 't1' }, { id: A, name: 'Bakery', organizationId: 't1' }, { id: 'c', name: 'Only to read', organizationId: 't2' }],
  }
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 100, height: 200, close: () => {} })))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => {}, drawImage: () => {} } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAAA')
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a picture shared from the phone', () => {
  it('is shown, asks for the app and one line, and goes only with Send', async () => {
    state.taken = [png()]
    await open('/reports?shared=picture&status=all')
    expect(box.querySelector('output')!.textContent).toBe('?status=all')
    expect(shown()!.src).toBe('data:image/jpeg;base64,AAAA')
    // Only the apps this person may write in, and none chosen for them.
    expect([...field('Which app').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Choose an app', 'Bakery', 'Shop'])
    type('What is wrong', 'The total is wrong')
    expect(send()!.disabled).toBe(true)
    type('Which app', B)
    expect(send()!.disabled).toBe(false)
    expect(calls).toHaveLength(0)
    await act(async () => send()!.click())
    expect(calls).toEqual([{ path: `/v1/admin/projects/${B}/reports`, body: { title: 'The total is wrong', description: 'The total is wrong', category: 'bug', screenshotDataUrl: 'data:image/jpeg;base64,AAAA' } }])
    // One picture, one report: no form is left that could send it twice.
    expect(send()).toBeNull()
    expect(box.querySelector('a')!.getAttribute('href')).toBe(`/reports/r-new?project=${B}`)
  })

  it('of the wrong type or size says so, and another can be chosen', async () => {
    await open('/reports?shared=type')
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/PNG, JPEG or WebP/)
    await open('/reports?shared=size')
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/too large. At most 25 MB/)
    await choose(png())
    expect(shown()).toBeTruthy()
    expect(box.querySelector('[role="status"]')).toBeNull()
  })

  it('that was already used says so, and of several the first is taken', async () => {
    await open('/reports?shared=picture')
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/already used/)
    state.taken = [png()]
    await open('/reports?shared=first')
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/this is the first/)
  })

  it('says when there is no app to send to', async () => {
    state.directory = { teams: [{ id: 't2', role: 'viewer' }], projects: [{ id: 'c', name: 'Only to read', organizationId: 't2' }] }
    state.taken = [png()]
    await open('/reports?shared=picture')
    expect(box.textContent).toContain('there is none to send a report to')
    type('What is wrong', 'The total is wrong')
    expect(send()!.disabled).toBe(true)
  })
})

describe('a picture chosen in the form', () => {
  it('makes the long text optional and can be removed again', async () => {
    await openForm(A)
    type('In one line', 'The total is wrong')
    expect(send()!.disabled).toBe(true)
    await choose(png())
    expect(send()!.disabled).toBe(false)
    act(() => [...box.querySelectorAll('button')].find((b) => b.textContent!.includes('Remove the picture'))!.click())
    expect(shown()).toBeNull()
    expect(send()!.disabled).toBe(true)
  })

  it('that is no picture, or damaged, says so and keeps what was written', async () => {
    await openForm(A)
    type('In one line', 'The total is wrong')
    await choose(new File(['x'], 'a.pdf', { type: 'application/pdf' }))
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/PNG, JPEG or WebP/)
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('no') }))
    await choose(png())
    expect(box.querySelector('[role="status"]')!.textContent).toMatch(/could not be opened/)
    expect((field('In one line') as HTMLInputElement).value).toBe('The total is wrong')
  })

  it('keeps the form when the server refuses, and explains an older server', async () => {
    await openForm(null)
    type('Which app', A)
    type('In one line', 'The total is wrong')
    await choose(png())
    state.reply = { ok: false, error: { code: 'VALIDATION_ERROR', message: "Unrecognized key(s) in object: 'screenshotDataUrl'" } }
    await act(async () => send()!.click())
    expect(box.querySelector('[role="alert"]')!.textContent).toMatch(/does not take pictures yet/)
    expect(shown()).toBeTruthy()
  })
})
