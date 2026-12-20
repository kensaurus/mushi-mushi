/**
 * @vitest-environment jsdom
 *
 * Creating an account accepts the Terms, and the Data Processing Addendum applies through them, so
 * the hosted console must say so before every way to create one: e-mail, Google and GitHub on the
 * sign-up tab, and Google and GitHub on the sign-in tab, which create an account too.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mode = vi.hoisted(() => ({ cloud: true }))
vi.mock('../lib/env', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), isCloudMode: () => mode.cloud }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ session: null, user: null, loading: false }) }))
vi.mock('../lib/authProviders', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEnabledAuthProviders: () => ({ providers: { google: true, github: true, passkeys: false }, loading: false }),
}))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })), supabase: { auth: {} } }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function show(path: string): Promise<HTMLElement> {
  vi.resetModules()
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const { LoginPage } = await import('./LoginPage')
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => {
    createRoot(host).render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(LoginPage)))
  })
  return host
}
afterEach(() => {
  document.body.replaceChildren()
  mode.cloud = true
})

const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('the Terms line on the sign-in page', () => {
  it.each(['/signup', '/login'])('%s shows it once, with links, before the e-mail form', async (path) => {
    const host = await show(path)
    const notices = host.querySelectorAll('[data-testid="terms-notice"]')
    expect(notices).toHaveLength(1)
    expect(notices[0].textContent).toMatch(/creating (an account|one), you accept the Terms and the Data Processing Addendum/)
    expect([...notices[0].querySelectorAll('a')].map((a) => a.getAttribute('href')?.split('/').pop())).toEqual(['terms', 'dpa', 'privacy'])
    expect(follows(notices[0], host.querySelector('#email')!)).toBe(true)
  })

  it('comes before the Google and GitHub buttons on the sign-up tab', async () => {
    const host = await show('/signup')
    const google = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Continue with Google'))!
    expect(follows(host.querySelector('[data-testid="terms-notice"]')!, google)).toBe(true)
  })

  it('is not shown on a self-hosted console, which has its own operator', async () => {
    mode.cloud = false
    expect((await show('/signup')).querySelector('[data-testid="terms-notice"]')).toBeNull()
  })
})

describe('a visitor who followed a shared link', () => {
  it.each(['/login', '/signup'])('%s offers the sample, the docs and the home page without an account', async (path) => {
    const nav = (await show(path)).querySelector('[data-testid="login-explore"]')!
    expect([...nav.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['See a sample diagnosis', 'Read the docs', 'What is Mushi Mushi?'])
    // In tests the docs are a local address with no /docs prefix; docsUrl.test.ts covers the live one.
    const [sample, docs, home] = [...nav.querySelectorAll('a')].map((a) => a.getAttribute('href')!)
    expect(sample).toMatch(/\/demo\/diagnosis$/)
    expect(docs).not.toBe(sample)
    expect(home).not.toMatch(/\/docs\/?$/)
  })

  it('is not shown on a self-hosted console', async () => {
    mode.cloud = false
    expect((await show('/login')).querySelector('[data-testid="login-explore"]')).toBeNull()
  })

  it('a touch screen does not open its keyboard over the heading; a mouse user can type at once', async () => {
    const media = (fine: boolean) => ((query: string) => ({ matches: fine && query === '(pointer: fine)', addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    window.matchMedia = media(false)
    await show('/login')
    expect(document.activeElement).toBe(document.body)
    document.body.replaceChildren()
    window.matchMedia = media(true)
    await show('/login')
    expect(document.activeElement?.id).toBe('email')
  })
})
