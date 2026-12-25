/**
 * @vitest-environment jsdom
 *
 * "What's stuck": each cause's one button asks first with the exact count,
 * posts only those ids, reads "Done · N set aside · Undo", and Undo puts them
 * back. "Send to my worker" puts each app's reports at the top of your worker's
 * queue, and its Undo takes them out again.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StuckCause } from '../../lib/stuckCauses'
import type { WorkerLane } from '../../lib/workers'

const state = vi.hoisted(() => {
  const echo = (_path: string, body: unknown): unknown => {
    const b = body as { reportIds?: string[]; revertIds?: string[] } | null
    const ids = (b?.reportIds ?? b?.revertIds ?? []) as string[]
    return { ok: true, data: { results: ids.map((id) => ({ id, ok: true, message: 'ok' })) } }
  }
  return { calls: [] as Array<{ path: string; method?: string; body: unknown }>, echo, respond: echo }
})

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string; method?: string } = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null
    state.calls.push({ path, method: opts.method, body })
    return state.respond(path, body)
  },
}))

import type { PipelineGroupsProps } from './PipelineGroups'
import { StuckCausesPanel } from './StuckCausesPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.calls = []
  state.respond = state.echo
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const NOW = Date.parse('2026-12-01T12:00:00Z')

const expireCause: StuckCause = {
  groupId: 'parked_after_tries',
  title: 'Mushi tried 3 fixes on each, closed them and stopped',
  count: 3,
  oldestAt: '2026-10-20T12:00:00Z',
  apps: [{ id: 'p1', name: 'glot.it', count: 2 }],
  action: { kind: 'pipeline', action: 'expire', ids: ['r1', 'r2'], reportIds: ['r1', 'r2'] },
  label: 'Expire them (2 of 3, oldest first)',
  confirm: 'Set 2 reports aside as stale.',
  hint: null,
  undoable: true,
  actionable: true,
}

const workerCause: StuckCause = {
  groupId: 'stopped_repo_check',
  title: "A check in your repo stopped the fix's commit",
  count: 2,
  oldestAt: '2026-11-20T00:00:00Z',
  apps: [{ id: 'p1', name: 'glot.it', count: 2 }],
  action: { kind: 'worker', items: [{ reportId: 'h1', projectId: 'p1' }, { reportId: 'h2', projectId: 'p1' }], noWorkerApps: [] },
  label: 'Send to my worker (2)',
  confirm: 'Put 2 reports at the top of your worker queue.',
  hint: 'The check that failed: readme-counts. Once that check passes on your main branch, send them again.',
  undoable: true,
  actionable: true,
}

const lane = { id: 'lane-1', hostId: 'h', projectId: 'p1', projectName: 'glot.it', name: 'glot', config: { mode: 'fix' } } as unknown as WorkerLane

async function render(causes: StuckCause[], onChanged = vi.fn(), extra: { startGroupId?: string; leadInStatus?: boolean; list?: PipelineGroupsProps } = {}) {
  await act(async () => {
    root.render(
      createElement(MemoryRouter, null, createElement(StuckCausesPanel, { causes, now: NOW, workerLanes: [lane], showApps: true, onChanged, groupHref: (id: string) => `/pipeline?group=${id}`, ...extra })),
    )
  })
  return onChanged
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
async function click(el: Element | null) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}
const confirmButton = () => [...document.querySelectorAll('button')].find((b) => b.hasAttribute('data-primary')) as HTMLElement

const solidActions = () => [...document.querySelectorAll('[data-testid$="-action"]')].filter((b) => b.getAttribute('data-button-strength') === 'main').map((b) => b.getAttribute('data-testid'))

describe('StuckCausesPanel', () => {
  it('the row marked Start here holds the one solid button, even when it opens its list (2026-12-05)', async () => {
    const decide: StuckCause = { ...workerCause, groupId: 'agent_decide', title: 'The agent says a person must decide', label: 'Decide each one', action: { kind: 'open' } as StuckCause['action'] }
    await render([decide, expireCause], vi.fn(), { startGroupId: 'agent_decide', leadInStatus: true })
    expect(q('whats-stuck-agent_decide')!.textContent).toMatch(/^Start here/)
    expect(solidActions()).toEqual(['whats-stuck-agent_decide-action'])
    // The reason to start with is the first row, whatever the server's order.
    expect(q('whats-stuck-list')!.querySelector('[data-list-row]')!.getAttribute('data-testid')).toBe('whats-stuck-agent_decide')
    // The status line above says how many reasons: no second lead here.
    expect(q('whats-stuck-lead')).toBeNull()
  })

  it('puts the reason to start with first even when the server lists it second (lead walk 2026-12-10)', async () => {
    const decide: StuckCause = { ...workerCause, groupId: 'agent_decide', title: 'The agent says a person must decide', label: 'Decide each one', action: { kind: 'open' } as StuckCause['action'] }
    await render([expireCause, decide], vi.fn(), { startGroupId: 'agent_decide', leadInStatus: true })
    const rows = [...q('whats-stuck-list')!.querySelectorAll('[data-list-row]')].map((r) => r.getAttribute('data-testid'))
    expect(rows).toEqual(['whats-stuck-agent_decide', 'whats-stuck-parked_after_tries'])
    expect(q('whats-stuck-agent_decide')!.textContent).toMatch(/^Start here/)
  })

  it('keeps the reasons and leaves out the buttons for someone who may only look', async () => {
    const link: StuckCause = { ...workerCause, groupId: 'refused', label: 'Check SDK health', action: { kind: 'link', to: '/connect' } }
    const list: PipelineGroupsProps = { groups: [], projectNames: new Map(), showApp: false, now: NOW, busyKey: null, results: new Map(), onAction: vi.fn(), readOnly: true }
    await render([expireCause, workerCause, link], vi.fn(), { list })
    expect(q('whats-stuck-parked_after_tries')!.textContent).toContain(expireCause.title)
    expect(q('whats-stuck-parked_after_tries-action')).toBeNull()
    expect(q('whats-stuck-stopped_repo_check-action')).toBeNull()
    expect(q('whats-stuck-refused-action')).not.toBeNull()
  })

  it('lists each cause with its count, age, apps and a link to see them', async () => {
    await render([expireCause, workerCause])
    expect(q('whats-stuck-lead')!.textContent).toBe('5 stuck · 2 reasons')
    const row = q('whats-stuck-parked_after_tries')!
    // One line a reason (2026-12-10): the count in its own column, the reason, the longest wait.
    expect(row.textContent).toContain('Mushi tried 3 fixes on each, closed them and stopped')
    expect(q('whats-stuck-parked_after_tries-count')!.textContent).toBe('3')
    expect(row.textContent).toContain('longest wait: 42 d')
    // The apps, See them and the hint open with the row.
    expect(q('whats-stuck-parked_after_tries-see')).toBeNull()
    await click(row.querySelector('[data-testid="list-row-toggle"]')!)
    await click(q('whats-stuck-stopped_repo_check')!.querySelector('[data-testid="list-row-toggle"]')!)
    expect(q('whats-stuck-parked_after_tries')!.textContent).toContain('glot.it')
    expect(q('whats-stuck-parked_after_tries-see')!.getAttribute('href')).toBe('/pipeline?group=parked_after_tries')
    expect(q('whats-stuck-stopped_repo_check-hint')!.textContent).toContain('readme-counts')
    // One solid button in the section (ADR 0099; live walk 2026-12-05 found four): the first reason.
    expect(solidActions()).toEqual(['whats-stuck-parked_after_tries-action'])
  })

  it('asks first, expires exactly the listed reports, says "Done · 2 set aside", and Undo puts them back', async () => {
    const changed = await render([expireCause])
    await click(q('whats-stuck-parked_after_tries-action'))
    expect(document.body.textContent).toContain('Set 2 reports aside as stale.')
    expect(state.calls).toEqual([])
    await click(confirmButton())
    expect(state.calls).toEqual([{ path: '/v1/admin/pipeline/actions', method: 'POST', body: { action: 'expire', reportIds: ['r1', 'r2'] } }])
    expect(q('whats-stuck-parked_after_tries-done')!.textContent).toBe('Done · 2 set aside · Undo')
    expect(changed).toHaveBeenCalledTimes(1)
    await click(q('whats-stuck-parked_after_tries-undo'))
    expect(state.calls[1]).toEqual({ path: '/v1/admin/pipeline/actions', method: 'POST', body: { action: 'unexpire', reportIds: ['r1', 'r2'] } })
    expect(q('whats-stuck-parked_after_tries-done')!.textContent).toBe('Undone · 2 put back')
  })

  it('sends to your worker at the top of its queue, and Undo takes them out', async () => {
    state.respond = (path) => (path.endsWith('/queue') ? { ok: true, data: { laneId: 'lane-1', reportIds: ['h1', 'h2'], added: 2 } } : { ok: true, data: { laneId: 'lane-1', reportIds: [] } })
    await render([workerCause])
    await click(q('whats-stuck-stopped_repo_check-action'))
    await click(confirmButton())
    expect(state.calls[0]).toEqual({ path: '/v1/admin/work/lanes/lane-1/queue', method: 'PUT', body: { reportIds: ['h1', 'h2'], front: true } })
    expect(q('whats-stuck-stopped_repo_check-done')!.textContent).toBe('Done · 2 sent to your worker · Undo')
    await click(q('whats-stuck-stopped_repo_check-undo'))
    expect(state.calls.slice(1).map((c) => c.body)).toEqual([
      { reportId: 'h1', to: 'remove' },
      { reportId: 'h2', to: 'remove' },
    ])
  })

  it('a group the Start here button runs points to it instead of a second button', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(StuckCausesPanel, { causes: [expireCause], now: NOW, workerLanes: [], showApps: false, onChanged: () => {}, groupHref: (id: string) => `/pipeline?group=${id}`, heroGroupIds: new Set(['parked_after_tries']) }),
        ),
      )
    })
    expect(q('whats-stuck-parked_after_tries-action')).toBeNull()
    expect(q('whats-stuck-parked_after_tries-hero')!.textContent).toBe('↑ Runs with Start here')
  })

  it('closes stale reverts by their ids, and Undo reopens them', async () => {
    const revert: StuckCause = { ...expireCause, groupId: 'revert_open', title: 'Mushi opened a revert and nobody acted', action: { kind: 'pipeline', action: 'close_revert', ids: ['v1', 'v2'], reportIds: [null, null] }, label: 'Close them (2)', confirm: 'Close 2 revert pull requests.' }
    await render([revert])
    await click(q('whats-stuck-revert_open-action'))
    await click(confirmButton())
    expect(state.calls[0]).toEqual({ path: '/v1/admin/pipeline/actions', method: 'POST', body: { action: 'close_revert', revertIds: ['v1', 'v2'] } })
    expect(q('whats-stuck-revert_open-done')!.textContent).toBe('Done · 2 closed · Undo')
    await click(q('whats-stuck-revert_open-undo'))
    expect(state.calls[1]!.body).toEqual({ action: 'reopen_revert', revertIds: ['v1', 'v2'] })
  })

  it('says when nothing is stuck', async () => {
    await render([])
    expect(q('whats-stuck-none')!.textContent).toBe('Nothing is stuck.')
  })
})
