/**
 * @vitest-environment jsdom
 *
 * The Linear card says only what this connection does. Linear lets just a
 * workspace admin make a webhook, so without its signing secret Mushi Mushi
 * never hears that an issue was completed; without a team it opens none. Both
 * can be saved here on their own, without pasting the API key again.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../../lib/env', async (original) => ({ ...(await original<object>()), RESOLVED_EXTERNAL_API_URL: 'https://api.example.test/functions/v1/api' }))

import { LinearIntegrationCard } from './LinearIntegrationCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (props: Partial<Parameters<typeof LinearIntegrationCard>[0]>) =>
  act(() => root.render(createElement(LinearIntegrationCard, { projectId: 'p-1', linearConnected: true, ...props })))
const save = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save')!
const type = (label: string, value: string) => act(() => {
  const input = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes(label))!.querySelector('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const sent = () => mocks.apiFetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)])

const CHECK = { id: 'c', kind: 'linear', status: 'ok' as const, latency_ms: 20, message: null, source: 'cron', checked_at: new Date().toISOString() }

it('says what works, and what is missing', () => {
  render({ teamId: 'team-uuid', hearsFromLinear: true })
  expect(host.textContent).toContain('✓ Opens an issue for a new critical or high report')
  expect(host.textContent).toContain('✓ Marks the report fixed when its issue is completed in Linear')
  render({})
  expect(host.textContent).toContain('Cannot open issues yet')
  expect(host.textContent).toContain('Does not hear about issues completed in Linear yet')
  expect(host.textContent).not.toContain('✓ Marks the report fixed')
  expect(host.textContent).toContain('https://api.example.test/functions/v1/webhooks-linear')
})

it.each([
  ['Team ID', ' team-2 ', { linear_team_id: 'team-2' }],
  ['Webhook signing secret', 'fake-secret', { linear_webhook_secret_ref: 'fake-secret' }],
  ['API key', 'fake-key', { linear_api_key_ref: 'fake-key' }],
])('saves the %s on its own', async (label, value, body) => {
  render({ teamId: 'team-1' })
  expect(save().disabled).toBe(true)
  type(label, value)
  await act(async () => save().click())
  expect(sent()).toEqual([['/v1/admin/integrations/platform/linear', body]])
})

it('a team that arrives after the first render is shown, not cleared by a save', async () => {
  render({})
  render({ teamId: 'team-1' })
  type('API key', 'fake-key')
  await act(async () => save().click())
  expect(sent()).toEqual([['/v1/admin/integrations/platform/linear', { linear_api_key_ref: 'fake-key' }]])
})

it('paused: it says that nothing is sent, and a person can resume it', () => {
  const onTogglePause = vi.fn()
  render({ teamId: 'team-1', paused: true, onTogglePause, sparkline: [CHECK], latestProbe: CHECK })
  expect(host.querySelector('[data-testid="status-pill"]')?.getAttribute('data-status')).toBe('paused')
  // One state, one sign: no bar of old checks, and Resume is the way on, not Reconnect.
  expect(host.querySelector('[aria-label="Recent health history"]')).toBeNull()
  expect(host.textContent).not.toContain('Reconnect')
  expect(host.textContent).toContain('Nothing is sent to Linear.')
  expect(host.textContent).not.toContain('✓ Opens an issue')
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resume')!.click())
  expect(onTogglePause).toHaveBeenCalledOnce()
  render({ teamId: 'team-1', paused: true, onTogglePause, canManage: false })
  expect(host.textContent).not.toContain('Resume')
})

it('running: shows its recent checks and Reconnect, and claims no MCP tools', () => {
  render({ teamId: 'team-1', sparkline: [CHECK], latestProbe: CHECK })
  expect(host.querySelector('[aria-label="Recent health history"]')).not.toBeNull()
  expect(host.textContent).toContain('Reconnect')
  expect(host.textContent).not.toContain('MCP')
})

it('Test and Pause stand there when it works, with their own signs; a member gets only Test', () => {
  const onTest = vi.fn()
  const onTogglePause = vi.fn()
  const named = (word: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === word)
  const shown = { teamId: 'team-1', latestProbe: CHECK, onTest, onTogglePause }
  render(shown)
  expect(named('Test')).toHaveLength(1)
  expect(named('Pause')).toHaveLength(1)
  const sign = (b: Element) => b.querySelector('svg')?.innerHTML
  expect(sign(named('Test')[0]!)).toBeTruthy()
  expect(sign(named('Test')[0]!)).not.toBe(sign(named('Pause')[0]!))
  act(() => named('Test')[0]!.click())
  expect(onTest).toHaveBeenCalledOnce()
  act(() => named('Pause')[0]!.click())
  expect(onTogglePause).toHaveBeenCalledOnce()
  render({ ...shown, canManage: false })
  expect(named('Test')).toHaveLength(1)
  expect(named('Pause').every((b) => b.disabled)).toBe(true)
})

it('the keyboard focus goes from Pause to Resume and back', () => {
  const button = (word: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === word)!
  const shown = { teamId: 'team-1', latestProbe: CHECK, onTogglePause: vi.fn() }
  render(shown)
  act(() => { button('Pause').focus(); button('Pause').click() })
  render({ ...shown, paused: true })
  expect(document.activeElement).toBe(button('Resume'))
  act(() => button('Resume').click())
  render(shown)
  expect(document.activeElement).toBe(button('Pause'))
})
