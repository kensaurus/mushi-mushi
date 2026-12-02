/**
 * @vitest-environment jsdom
 *
 * The docs bridge hands a docs sync token to the docs window that opened
 * it. It must only do so for an allowed docs origin, never post to a local
 * dev server from a production console, never post without an explicit
 * Allow click, and never post the console's own session token: the docs
 * live on kensaur.us, an origin shared with other apps (ADR 0091).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { docsBridgeAllowedOrigins } from '../lib/docsBridgeOrigins'

const SESSION = {
  access_token: 'fake-access-token',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { email: 'dev@example.com' },
}

vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: SESSION, loading: false }) }))
const DOCS_TOKEN = 'mdt_docs-only-token.sig'
const apiFetch = vi.fn(async (_path: string, _opts?: unknown) => ({
  ok: true as const,
  data: { token: DOCS_TOKEN, expiresAt: 1_900_000_000 },
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: (path: string, opts?: unknown) => apiFetch(path, opts),
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: SESSION } })),
      refreshSession: vi.fn(async () => ({ data: { session: SESSION } })),
    },
  },
}))
vi.mock('../lib/env', () => ({ RESOLVED_API_URL: 'https://api.example.test' }))
vi.mock('../lib/activeProject', () => ({ getActiveProjectIdSnapshot: () => 'project-1' }))
vi.mock('../lib/activeOrg', () => ({ getActiveOrgIdSnapshot: () => 'org-1' }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))

describe('docsBridgeAllowedOrigins', () => {
  it('allows only the hosted docs when the console runs in production', () => {
    const allowed = docsBridgeAllowedOrigins('kensaur.us')
    expect(allowed.has('https://kensaur.us')).toBe(true)
    expect(allowed.has('http://localhost:3000')).toBe(false)
    expect(allowed.has('http://127.0.0.1:3001')).toBe(false)
  })

  it('drops local origins added through the env allowlist in production', () => {
    const allowed = docsBridgeAllowedOrigins('kensaur.us', 'http://localhost:4000, https://docs.example.com')
    expect(allowed.has('http://localhost:4000')).toBe(false)
    expect(allowed.has('https://docs.example.com')).toBe(true)
  })

  it('allows local docs dev servers when the console itself runs locally', () => {
    const allowed = docsBridgeAllowedOrigins('localhost')
    expect(allowed.has('http://localhost:3000')).toBe(true)
    expect(allowed.has('http://127.0.0.1:3001')).toBe(true)
    expect(docsBridgeAllowedOrigins('127.0.0.1').has('http://localhost:3001')).toBe(true)
  })
})

describe('DocsBridgePage consent', () => {
  let container: HTMLDivElement
  let root: Root
  const postMessage = vi.fn()

  beforeEach(() => {
    postMessage.mockClear()
    apiFetch.mockClear()
    Object.defineProperty(window, 'opener', { value: { postMessage }, configurable: true, writable: true })
    vi.spyOn(window, 'close').mockImplementation(() => {})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  async function render(returnOrigin: string, nonce = 'n1') {
    const { DocsBridgePage } = await import('./DocsBridgePage')
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [`/docs-bridge?nonce=${nonce}&returnOrigin=${encodeURIComponent(returnOrigin)}`] },
          createElement(DocsBridgePage),
        ),
      )
    })
  }

  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)

  it('asks before signing the docs in, and posts nothing until Allow', async () => {
    await render('https://kensaur.us')
    expect(container.textContent).toContain('Sign in to the docs as dev@example.com?')
    expect(container.textContent).toContain('https://kensaur.us')
    expect(postMessage).not.toHaveBeenCalled()
    expect(apiFetch).not.toHaveBeenCalled()

    await act(async () => {
      button('Allow')!.click()
    })
    expect(postMessage).toHaveBeenCalledTimes(1)
    const [payload, origin] = postMessage.mock.calls[0]
    expect(origin).toBe('https://kensaur.us')
    expect(payload).toMatchObject({ type: 'mushi:docs-bridge:token', nonce: 'n1', accessToken: DOCS_TOKEN })
  })

  it('hands the docs a docs-only token, never the console session', async () => {
    await render('https://kensaur.us')
    await act(async () => {
      button('Allow')!.click()
    })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch.mock.calls[0]![0]).toBe('/v1/admin/migrations/docs-token')
    expect(apiFetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', cache: 'no-store' })
    expect(JSON.stringify(postMessage.mock.calls)).not.toContain(SESSION.access_token)
  })

  it('posts nothing when the docs token cannot be made', async () => {
    apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'x' } } as never)
    await render('https://kensaur.us')
    await act(async () => {
      button('Allow')!.click()
    })
    expect(postMessage).not.toHaveBeenCalled()
    expect(container.textContent).toContain('could not be made right now')
  })

  it('posts nothing when the user cancels', async () => {
    await render('https://kensaur.us')
    await act(async () => {
      button('Cancel')!.click()
    })
    expect(postMessage).not.toHaveBeenCalled()
    expect(container.textContent).toContain('The docs did not get your sign-in')
  })

  it('refuses an origin that is not on the allowlist without offering Allow', async () => {
    await render('https://evil.example')
    expect(button('Allow')).toBeUndefined()
    expect(container.textContent).toContain("doesn't recognise")
    expect(postMessage).not.toHaveBeenCalled()
    // The way back never points at the unvetted site.
    const back = Array.from(container.querySelectorAll('a')).find((a) => a.textContent?.trim() === 'Back to docs')
    expect(back).toBeDefined()
    expect(back!.getAttribute('href')).not.toContain('evil.example')
  })

  it('a link without a nonce says it expired, in plain words, with a way back', async () => {
    await render('https://kensaur.us', '')
    expect(container.textContent).toContain('This sign-in link has expired')
    expect(container.textContent).not.toContain('nonce')
    const back = Array.from(container.querySelectorAll('a')).find((a) => a.textContent?.trim() === 'Back to docs')
    expect(back?.getAttribute('href')).toBe('https://kensaur.us')
  })
})
