/**
 * @vitest-environment jsdom
 * FILE: apps/admin/src/components/home/NeedsYouCard.onePrompt.test.tsx
 * PURPOSE: Somebody whose running app is broken finds the one prompt under "Fix these first" (owner, 2026-12-30:
 *          "it should also help existing users who are fumbling in the console").
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixFirstItem, HomeSection } from '../../lib/projectHome'

const state = vi.hoisted(() => ({ role: 'owner' as string | null }))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({}) }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: state.role }) }))

import { NeedsYouCard } from './NeedsYouCard'

const ok = <T,>(data: T): HomeSection<T> => ({ status: 'ok', data, connect: null, error: null })
const cause: FixFirstItem = { id: 'k', key: 'k', part: 'ai_keys', severity: 'critical', title: 'A key stopped working', detail: '', affects: null, fix: { kind: 'one_click', label: 'Fix it', to: '/fix' } }

describe('the one prompt under "Fix these first"', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })
  const link = (fixFirst: FixFirstItem[]) => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(NeedsYouCard, { section: ok([]), fixFirst: ok(fixFirst) }))))
    return host.querySelector<HTMLAnchorElement>('[data-testid="home-one-prompt"] a')
  }

  it('is there for owners and admins, and is never the filled button', () => {
    for (const role of ['owner', 'admin']) {
      state.role = role
      expect(link([cause])?.getAttribute('href'), role).toBe('/onboarding?tab=prompt')
    }
    expect(link([cause])!.dataset.buttonStrength).toBeUndefined()
  })

  it('is not there for others, nor when nothing is broken', () => {
    state.role = 'member'
    expect(link([cause])).toBeNull()
    state.role = 'owner'
    expect(link([])).toBeNull()
  })
})
