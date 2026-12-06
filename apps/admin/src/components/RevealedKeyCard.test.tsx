/**
 * @vitest-environment jsdom
 */

/**
 * QA bug 138: a freshly minted report:write SDK key opened on ".env.local (MCP)"
 * and offered .cursor/mcp.json, MCP configs that cannot list a single tool.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { RevealedKeyCard, defaultModeFor, isMcpCapableKey } from './RevealedKeyCard'
import { mushiEnvVarsForBundler, type ProjectMushiEnvVars } from '../lib/projectMushiEnv'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('RevealedKeyCard paste targets', () => {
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

  function mount(scopes: string[], extra: { repoConnected?: boolean; sdkEnv?: ProjectMushiEnvVars | null } = {}) {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(RevealedKeyCard, {
            projectId: 'p1',
            projectName: 'Acme',
            projectSlug: 'acme',
            apiKey: 'mushi_secret',
            scopes,
            ...extra,
            onDismiss: () => {},
          }),
        ),
      )
    })
  }

  const tabIds = () =>
    Array.from(container.querySelectorAll('[data-testid^="revealed-key-mode-"]')).map((el) =>
      el.getAttribute('data-testid')!.replace('revealed-key-mode-', ''),
    )

  it('an SDK key opens on the SDK env block and offers no MCP config', () => {
    mount(['report:write'])
    expect(tabIds()).not.toContain('cursor')
    expect(tabIds()).not.toContain('env')
    const payload = container.querySelector('[data-testid="revealed-key-payload-sdk"]')!.textContent ?? ''
    expect(payload).toContain('NEXT_PUBLIC_MUSHI_API_KEY=mushi_secret')
  })

  // UW-6 (user-walk 2026-12-06): the SDK env tab said NEXT_PUBLIC_* while the Script tag was chosen.
  it('with the Script tag chosen there is no env block: the raw key leads', () => {
    mount(['report:write'], { sdkEnv: null })
    expect(tabIds()).not.toContain('sdk')
    expect(container.querySelector('[data-testid="revealed-key-payload-raw"]')?.textContent).toContain('mushi_secret')
    expect(container.textContent).not.toContain('NEXT_PUBLIC_')
  })

  it('the env block uses the names the chosen setup reads (Vite)', () => {
    mount(['report:write'], { sdkEnv: mushiEnvVarsForBundler('vite') })
    const payload = container.querySelector('[data-testid="revealed-key-payload-sdk"]')!.textContent ?? ''
    expect(payload).toContain('VITE_MUSHI_API_KEY=mushi_secret')
    expect(payload).not.toContain('NEXT_PUBLIC_')
  })

  it('an MCP key keeps the MCP targets', () => {
    mount(['mcp:read', 'mcp:write'])
    expect(tabIds()).toEqual(expect.arrayContaining(['env', 'cursor', 'raw']))
    expect(tabIds()).not.toContain('sdk')
  })

  function payloadOf(mode: string): string {
    act(() => {
      ;(container.querySelector(`[data-testid="revealed-key-mode-${mode}"]`) as HTMLButtonElement).click()
    })
    return container.querySelector(`[data-testid="revealed-key-payload-${mode}"]`)!.textContent ?? ''
  }

  it('MCP snippets pin the app id when no repo is connected', () => {
    mount(['mcp:read'])
    expect(payloadOf('cursor')).toContain('"MUSHI_PROJECT_ID": "p1"')
    expect(payloadOf('env')).toMatch(/^MUSHI_PROJECT_ID=p1$/m)
  })

  it('with a connected repo the MCP snippets leave the id out, the .env keeps it as an optional line', () => {
    mount(['mcp:read'], { repoConnected: true })
    expect(payloadOf('cursor')).not.toContain('MUSHI_PROJECT_ID')
    const env = payloadOf('env')
    expect(env).not.toMatch(/^MUSHI_PROJECT_ID=/m)
    expect(env).toContain('# MUSHI_PROJECT_ID=p1')
  })

  it('helpers', () => {
    expect(isMcpCapableKey(['report:write'])).toBe(false)
    expect(isMcpCapableKey(['mcp:write'])).toBe(true)
    expect(defaultModeFor('acme', ['report:write'])).toBe('sdk')
    expect(defaultModeFor('acme', ['mcp:read'])).toBe('env')
  })
})
