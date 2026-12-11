/**
 * @vitest-environment jsdom
 *
 * The account button's name holds the words on it, as axe reads them. axe's
 * label-content-name-mismatch takes the visible text from every text node on screen, aria-hidden
 * ones included, joined with no space. An account with no picture showed its initials as text
 * ("CL"), so axe read "CLclaude-lead-agent@…" and failed the rule on every page of the signed-in
 * Screens check of 0.1.836. The initials are now drawn by CSS from data-initials.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@supabase/supabase-js'

vi.mock('../lib/auth', () => ({ useAuth: () => ({ signInWithGoogle: vi.fn(), signInWithGitHub: vi.fn() }) }))
vi.mock('../lib/accountSessions', () => ({
  useAccounts: () => ({ accounts: [], activeUserId: null }),
  addAccount: vi.fn(),
  switchToAccount: vi.fn(),
  removeAccount: vi.fn(),
  clearAllAccounts: vi.fn(),
}))
vi.mock('./PlanBadge', () => ({ PlanBadge: () => null }))

import { SidebarUserCard } from './SidebarUserCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** axe's visible text for the rule: every text node, aria-hidden included, joined with nothing between. */
function onScreenText(el: Element): string {
  const parts: string[] = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) parts.push(n.textContent ?? '')
    else if (n.nodeType === 1 && !(n as Element).hasAttribute('hidden') && !(n as Element).classList.contains('sr-only')) n.childNodes.forEach(walk)
  }
  el.childNodes.forEach(walk)
  return parts.join('')
}

/** axe's curateString: punctuation dropped, spaces folded, lower case. */
const curate = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()

const user = (meta: Record<string, unknown>) =>
  ({ id: 'u1', email: 'claude-lead-agent@example.com', app_metadata: { provider: 'email' }, user_metadata: meta }) as unknown as User

describe('SidebarUserCard account button', () => {
  it('with no picture: the initials are not text, so the name holds every word on screen', () => {
    act(() => root.render(createElement(SidebarUserCard, { user: user({}), signOut: vi.fn(), menuTop: true })))
    const button = host.querySelector('button[aria-haspopup="menu"]')!
    const disc = button.querySelector('[data-initials]')!
    expect(disc.getAttribute('data-initials')).toMatch(/^[A-Z]{1,2}$/)
    expect(disc.textContent).toBe('')
    expect(curate(button.getAttribute('aria-label') ?? '')).toContain(curate(onScreenText(button)))
  })

  it('with a picture: the image has no text and an empty alt', () => {
    act(() => root.render(createElement(SidebarUserCard, { user: user({ avatar_url: 'https://example.com/a.png' }), signOut: vi.fn(), menuTop: true })))
    const button = host.querySelector('button[aria-haspopup="menu"]')!
    expect(button.querySelector('img')!.getAttribute('alt')).toBe('')
    expect(curate(button.getAttribute('aria-label') ?? '')).toContain(curate(onScreenText(button)))
  })
})
