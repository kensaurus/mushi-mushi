/**
 * @vitest-environment jsdom
 *
 * The coding agent per app on a worker (ADR 0080): picking Cursor saves the agent and Grok 4.7
 * in one change; a machine that cannot run Cursor yet says exactly what to do, in order.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentModelOptions, LaneAgentPicker, laneAgentView, suggestedModel } from './LaneAgentPicker'
import type { WorkerHost, WorkerLane } from '../../lib/workers'

vi.mock('./SwitchCursorAccount', () => ({ SwitchCursorAccountDialog: () => createElement('div', { 'data-testid': 'switch-dialog' }) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = (over: Partial<WorkerHost> = {}, status: Record<string, unknown> = {}): WorkerHost => ({
  id: 'h1',
  hostname: 'k',
  platform: 'windows',
  version: '0.44.0',
  online: true,
  lastHeartbeatAt: '2026-12-01T10:00:00Z',
  status: { agent: 'claude', can: ['cursor_login', 'lane_agent'], ...status },
  guards: { max_agents: 2, min_free_mem_gb: 5, gh_floor: 800 },
  revoked: false,
  mine: true,
  canLaneAgent: true,
  canSwitchAccount: true,
  ...over,
})
const lane = (agent: WorkerLane['agent'], status: Record<string, unknown> = {}, model: string | null = 'opus') =>
  ({ agent, status, config: { paused: false, concurrency: 1, model, mode: 'fix', stop_at: null, drain: false, prune_own: false } }) as unknown as WorkerLane

describe('laneAgentView', () => {
  it('runs the machine default with nothing to do when no agent is set', () => {
    expect(laneAgentView(lane(null), host())).toMatchObject({ machine: 'claude', chosen: null, runsOn: 'claude', steps: [] })
  })
  it('an older CLI: update it first, and install the Cursor CLI', () => {
    const v = laneAgentView(lane('cursor'), host({ canLaneAgent: false, version: '0.43.0' }))
    expect(v.runsOn).toBe('claude')
    expect(v.steps.map((s) => s.kind)).toEqual(['update_cli', 'install'])
    // The host fixture's platform picks the command (lib/workerUpdate.ts); every step links the docs.
    expect(v.steps[0]!.text).toMatch(/The Mushi Mushi CLI on k runs .* for every app\. .*Update it with this command/)
    expect(v.steps[0]!.link).toEqual({ label: 'How to update a worker', href: expect.stringMatching(/\/sdks\/cli#updating-a-worker$/) })
  })
  it('an older CLI on a Linux or WSL2 worker: the update goes to the copy the service runs', () => {
    const linux = laneAgentView(lane('cursor'), host({ canLaneAgent: false, version: '0.43.0', platform: 'wsl2' }))
    expect(linux.steps[0]!.command).toMatch(/^P=\$\(systemctl --user show -p ExecStart --value mushi-worker .* npm i -g --prefix .* && systemctl --user restart mushi-worker$/)
    expect(linux.steps[0]!.text).toMatch(/updates the copy the worker service runs and restarts it:$/)
    const win = laneAgentView(lane('cursor'), host({ canLaneAgent: false, version: '0.43.0', platform: 'windows' }))
    expect(win.steps[0]!.command).toBe('npm i -g @mushi-mushi/cli@latest')
    expect(win.steps[0]!.text).toMatch(/Update it with this command, then restart the worker:$/)
  })
  it('no Cursor CLI on the machine: install it, with the link', () => {
    const v = laneAgentView(lane('cursor'), host({}, { agentChecks: { cursor: { result: 'missing', ageSec: 3 } } }))
    expect(v.steps).toEqual([expect.objectContaining({ kind: 'install', link: { href: 'https://cursor.com/cli', label: 'Install the Cursor CLI' } })])
    expect(v.steps[0]!.text).toMatch(/Cursor is not installed on k\. .*Until then this app runs on Claude Code\./)
  })
  it('signed out: sign in; out of usage: rests 30 minutes; signed in: runs Cursor', () => {
    expect(laneAgentView(lane('cursor'), host({}, { agentChecks: { cursor: { result: 'signed_out', ageSec: 3 } } })).steps[0]!.kind).toBe('sign_in')
    expect(laneAgentView(lane('cursor', { agentFallback: 'unavailable' }), host({}, { agentChecks: { cursor: { result: 'signed_in', ageSec: 3 } } })).steps[0]!.kind).toBe('resting')
    expect(laneAgentView(lane('cursor'), host({}, { agentChecks: { cursor: { result: 'signed_in', ageSec: 3 } } }))).toMatchObject({ runsOn: 'cursor', steps: [] })
  })
  it('never says "lane" to the owner', () => {
    for (const h of [host({ canLaneAgent: false }), host({}, { agentChecks: { cursor: { result: 'missing', ageSec: 1 } } }), host({}, { agentChecks: { cursor: { result: 'signed_out', ageSec: 1 } } })]) {
      for (const s of laneAgentView(lane('cursor'), h).steps) expect(s.text).not.toMatch(/\blane\b/i)
    }
  })
})

describe('models', () => {
  it('offers what the machine\'s Cursor account lists, and picks Grok 4.7 when it has it', () => {
    const h = host({}, { models: { cursor: ['auto', 'gpt-5', 'grok-4.7', 'grok-4.7-xhigh-fast'] } })
    expect(agentModelOptions('cursor', h)).toEqual(['auto', 'gpt-5', 'grok-4.7', 'grok-4.7-xhigh-fast'])
    expect(suggestedModel('cursor', 'opus', agentModelOptions('cursor', h))).toBe('grok-4.7-xhigh-fast')
    expect(suggestedModel('cursor', 'opus', ['auto', 'gpt-5'])).toBeNull()
    expect(suggestedModel('claude', 'grok-4.7-xhigh-fast', agentModelOptions('claude', h))).toBeNull()
    expect(suggestedModel('claude', 'opus', agentModelOptions('claude', h))).toBe('opus')
  })
})

describe('LaneAgentPicker', () => {
  let root: Root | null = null
  let el: HTMLElement | null = null
  afterEach(() => {
    act(() => root?.unmount())
    el?.remove()
  })
  it('one pick saves Cursor and Grok 4.7 together', async () => {
    const save = vi.fn(async () => {})
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    const h = host({}, { agentChecks: { cursor: { result: 'signed_in', ageSec: 3 } }, models: { cursor: ['grok-4.7-xhigh-fast'] } })
    act(() => root!.render(createElement(LaneAgentPicker, { lane: lane(null), host: h, testId: 't', busy: null, save })))
    const select = el.querySelector('[data-testid="t-agent"]') as HTMLSelectElement
    await act(async () => {
      select.value = 'cursor'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(save).toHaveBeenCalledWith('agent', { agent: 'cursor', model: 'grok-4.7-xhigh-fast' })
  })
  it('a signed-out Cursor offers the sign-in right there', async () => {
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    const h = host({}, { agentChecks: { cursor: { result: 'signed_out', ageSec: 3 } } })
    act(() => root!.render(createElement(LaneAgentPicker, { lane: lane('cursor'), host: h, testId: 't', busy: null, save: async () => {} })))
    const btn = el.querySelector('[data-testid="t-agent-sign-in"]') as HTMLButtonElement
    expect(btn.textContent).toMatch(/Sign in to Cursor on k/)
    await act(async () => btn.click())
    expect(el.querySelector('[data-testid="switch-dialog"]')).not.toBeNull()
  })
})
