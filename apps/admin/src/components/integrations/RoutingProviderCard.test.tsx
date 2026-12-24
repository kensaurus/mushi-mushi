/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/integrations/RoutingProviderCard.test.tsx
 * PURPOSE: Routing cards respect the caller's role and keep tokens out of
 *          password managers.
 *
 * Why (2026-10-04, QA entries 34 and 271): members saw Edit, Pause and
 * Disconnect on every routing card, and each click ended in a 403. Token
 * fields were type="password", so browsers offered to save a Jira token as
 * the site login.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoutingProviderCard } from './RoutingProviderCard'
import { ROUTING_PROVIDERS, type RoutingIntegration } from './types'

const JIRA = ROUTING_PROVIDERS.find((p) => p.type === 'jira')!
const EXISTING = { integration_type: 'jira', config: {}, is_active: true } as unknown as RoutingIntegration

const CHECKED = { id: 'ok', kind: 'jira', status: 'ok', latency_ms: 9, message: null, source: 'cron', checked_at: new Date().toISOString() }

function baseProps(over: Record<string, unknown> = {}) {
  return {
    provider: JIRA,
    existing: EXISTING,
    isEditing: false,
    draft: {},
    saving: false,
    testing: false,
    latestProbe: undefined,
    sparkline: [],
    onStartEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onChangeField: vi.fn(),
    onSave: vi.fn(),
    onTest: vi.fn(),
    onTogglePause: vi.fn(),
    onDisconnect: vi.fn(),
    ...over,
  }
}

describe('RoutingProviderCard', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('disables write controls for members but keeps Test', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ canManage: false })))
    })
    const byLabel = (l: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${l}"]`)
    expect(byLabel('Disconnect integration')?.disabled).toBe(true)
    expect(byLabel('Pause integration')?.disabled).toBe(true)
    expect(byLabel('Edit integration')?.disabled).toBe(true)
    // Never checked: the state offers the test itself, so there is one button for it, not two.
    const tests = () => [...container.querySelectorAll('button')].filter((b) => /^Test/.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
    expect(tests().map((b) => [b.textContent?.trim(), b.disabled])).toEqual([['Test now', false]])
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ canManage: false, latestProbe: CHECKED }) as never))
    })
    expect(tests()).toHaveLength(1)
    expect(byLabel('Test connection')?.disabled).toBe(false)
  })

  it('paused: the pause sign and Resume, without the bar or edge of an old check', async () => {
    const down = { id: 'x', kind: 'jira', status: 'down', latency_ms: 9, message: 'HTTP 401', source: 'cron', checked_at: new Date().toISOString() }
    const onTogglePause = vi.fn()
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: { ...EXISTING, is_active: false }, latestProbe: down, sparkline: [down, down], onTogglePause }) as never))
    })
    expect(container.querySelector('[data-testid="status-pill"]')?.getAttribute('data-status')).toBe('paused')
    expect(container.querySelector('[aria-label="Recent health history"]')).toBeNull()
    expect(container.innerHTML).not.toContain('border-l-danger')
    const resume = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resume')!
    act(() => resume.click())
    expect(onTogglePause).toHaveBeenCalledOnce()
  })

  it('paused: Resume is there once; a member still sees it, disabled', async () => {
    const paused = { ...EXISTING, is_active: false }
    const resumes = () => [...container.querySelectorAll('button')].filter((b) => /^Resume/.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''))
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: paused })))
    })
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]?.textContent?.trim()).toBe('Resume')
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: paused, canManage: false })))
    })
    expect(resumes()).toHaveLength(1)
    expect(resumes()[0]?.disabled).toBe(true)
  })

  it('gives the text a width of its own, so on a phone the buttons go below it', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps()))
    })
    const text = container.querySelector('h3')!.closest('.flex-1')!
    expect(text.className).toContain('basis-64')
    expect(text.parentElement!.className).toContain('flex-wrap')
  })

  it('on a phone each icon button shows its word, and Test has a sign of its own', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ latestProbe: CHECKED }) as never))
    })
    const words = [...container.querySelectorAll('.sm\\:hidden')]
    expect(words.map((w) => w.textContent)).toEqual(['Test', 'Pause', 'Disconnect', 'Open', 'Edit'])
    // The spoken name starts with the word on the button.
    for (const w of words) expect(w.closest('button, a')?.getAttribute('aria-label')).toMatch(new RegExp(`^${w.textContent}`))
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: { ...EXISTING, is_active: false } })))
    })
    const sign = (el?: Element | null) => el?.querySelector('svg path')?.getAttribute('d')
    const resume = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resume')
    expect(sign(resume)).toBeTruthy()
    expect(sign(container.querySelector('button[aria-label="Test connection"]'))).not.toBe(sign(resume))
  })

  /** Presses the button, then shows the card as the server answers. */
  async function pressThenShow(press: () => HTMLButtonElement, active: boolean, meanwhile?: () => void) {
    await act(async () => {
      press().focus()
      press().click()
    })
    meanwhile?.()
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: { ...EXISTING, is_active: active } })))
    })
  }
  const pauseButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Pause integration"]')!
  const resumeButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resume')!

  it('after Pause the keyboard focus is on Resume', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps()))
    })
    await pressThenShow(pauseButton, false)
    expect(document.activeElement).toBe(resumeButton())
  })

  it('after Resume the keyboard focus is on Pause', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: { ...EXISTING, is_active: false } })))
    })
    await pressThenShow(resumeButton, true)
    expect(document.activeElement).toBe(pauseButton())
  })

  it('leaves the focus alone when the person moved on while it was saving', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps()))
    })
    const edit = () => container.querySelector<HTMLButtonElement>('button[aria-label="Edit integration"]')!
    await pressThenShow(pauseButton, false, () => edit().focus())
    expect(document.activeElement).toBe(edit())
  })

  it('keeps write controls for owners and admins', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps()))
    })
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Disconnect integration"]')?.disabled).toBe(false)
  })

  it('shows one Connect button when the provider is not connected', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ existing: undefined })))
    })
    const connects = [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Connect')
    expect(connects).toHaveLength(1)
    expect(container.querySelector('button[aria-label="Edit integration"]')).toBeNull()
  })

  it('renders the API token as a masked text field, not a password field', async () => {
    await act(async () => {
      root.render(createElement(RoutingProviderCard, baseProps({ isEditing: true })))
    })
    expect(container.querySelector('input[type="password"]')).toBeNull()
    const masked = container.querySelector<HTMLInputElement>('input[data-mushi-mask]')
    expect(masked?.type).toBe('text')
  })
})
