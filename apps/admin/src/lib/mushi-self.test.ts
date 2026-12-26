/**
 * FILE: apps/admin/src/lib/mushi-self.test.ts
 * PURPOSE: Verify the admin console's self-reporting SDK initialization and
 *          page-level bug launcher behavior.
 *
 * OVERVIEW:
 * - Pins the Vite-compatible SDK import and disabled configuration behavior.
 * - Verifies console analytics metadata and modal-aware launcher visibility.
 * - Covers mounted dialogs, hidden ancestors, native dialogs, and transitions.
 *
 * DEPENDENCIES:
 * - Vitest and jsdom provide module mocks, DOM APIs, and async assertions.
 * - `mushi-self.ts` and `consoleDialogLauncher.ts` provide the tested behavior.
 *
 * USAGE:
 * - Runs through the `@mushi-mushi/admin` Vitest suite.
 * - Mocks `@mushi-mushi/web` so assertions observe SDK calls without ingest.
 *
 * TECHNICAL DETAILS:
 * - Fresh module imports reset singleton initialization between test cases.
 * - Mutation and transition checks assert launcher hide/show synchronization.
 *
 * NOTES:
 * - Tests must clean up DOM nodes and the document modal marker.
 * - Environment values are synthetic and never reach an external service.
 */

import { readFileSync } from 'node:fs'
import { CONSOLE_MODAL_SELECTOR } from './consoleDialogLauncher'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ cloud: true }))
const web = vi.hoisted(() => {
  const instance = {
    setTrigger: vi.fn(),
    hide: vi.fn(),
    show: vi.fn(),
    identify: vi.fn(),
    setMetadata: vi.fn(),
    track: vi.fn(),
    report: vi.fn(),
  }
  return { instance, init: vi.fn(() => instance) }
})

vi.mock('@mushi-mushi/web', () => ({ Mushi: { init: web.init } }))
vi.mock('./sentry', () => ({ Sentry: { captureMessage: vi.fn(), captureException: vi.fn() } }))
vi.mock('./env', () => ({ isCloudMode: () => server.cloud, RESOLVED_API_URL: 'https://api.example.test/functions/v1/api' }))

const INIT_KEY = '__mushi_admin_self_init__'

async function freshModule() {
  vi.resetModules()
  return import('./mushi-self')
}

describe('mushi-self', () => {
  beforeEach(() => {
    delete (window as unknown as Record<string, unknown>)[INIT_KEY]
    web.init.mockClear()
    for (const fn of Object.values(web.instance)) fn.mockClear()
  })

  afterEach(() => {
    server.cloud = true
    vi.unstubAllEnvs()
  })

  it('imports @mushi-mushi/web with a plain dynamic import Vite can bundle', () => {
    const source = readFileSync(join(__dirname, 'mushi-self.ts'), 'utf8')
    expect(source).toMatch(/await import\('@mushi-mushi\/web'\)/)
    expect(source).not.toMatch(/import\(\s*\/\*\s*@vite-ignore/)
  })

  it('is a no-op when the self-project env vars are absent', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', '')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', '')
    const { initMushiSelf, isMushiSelfEnabled } = await freshModule()

    expect(isMushiSelfEnabled()).toBe(false)
    await expect(initMushiSelf()).resolves.toBeNull()
    expect(web.init).not.toHaveBeenCalled()
  })

  it('never asks for the newest SDK version: the console ships the one it was built with', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    const { initMushiSelf } = await freshModule()
    await initMushiSelf()
    expect(web.init).toHaveBeenCalledWith(expect.objectContaining({ widget: expect.objectContaining({ outdatedBanner: 'off' }) }))
  })

  // Console review 2026-12-18 (U5): a Japanese browser got a Japanese widget on the English console.
  it('speaks the console\'s language, English, whatever the browser\'s language', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    const { initMushiSelf } = await freshModule()
    await initMushiSelf()
    expect(web.init).toHaveBeenCalledWith(expect.objectContaining({ widget: expect.objectContaining({ locale: 'en' }) }))
    const html = readFileSync(join(__dirname, '..', '..', 'index.html'), 'utf8')
    expect(html).toMatch(/<html lang="en"/)
  })

  it('initialises with the console analytics surface and a visible launcher', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    vi.stubEnv('VITE_MUSHI_SELF_API_ENDPOINT', '')
    const { initMushiSelf, getMushiSelf } = await freshModule()

    const sdk = await initMushiSelf({ userId: 'user-1', activeProjectId: 'proj-a' })

    expect(sdk).toBe(web.instance)
    expect(getMushiSelf()).toBe(web.instance)
    expect(web.init).toHaveBeenCalledTimes(1)
    expect(web.init).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-self',
        apiKey: 'mushi_self_key',
        apiEndpoint: 'https://api.example.test/functions/v1/api',
        runtimeConfig: false,
        analytics: { surface: 'console', idleTimeoutMs: 30 * 60_000 },
        widget: expect.objectContaining({
          trigger: 'auto',
          hideOnSelector: 'html[data-mushi-console-modal], [data-report-in-frame]',
        }),
      }),
    )
    expect(web.instance.setTrigger).not.toHaveBeenCalled()
    expect(web.instance.hide).not.toHaveBeenCalled()
    expect(web.instance.identify).toHaveBeenCalledWith('user-1', {})
    expect(web.instance.setMetadata).toHaveBeenCalledWith('active_project_id', 'proj-a')
  })

  it.each([[true, 'kensaurus@gmail.com'], [false, undefined]])('names our inbox only on Mushi Mushi Cloud (cloud: %s)', async (cloud, contactEmail) => {
    server.cloud = cloud
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    const { initMushiSelf } = await freshModule()
    await initMushiSelf()
    const [config] = web.init.mock.calls[0] as unknown as [{ widget: { betaMode: { contactEmail?: string } } }]
    expect(config.widget.betaMode.contactEmail).toBe(contactEmail)
  })

  // mushi-report: f859755d-dc4b-4845-930d-bf84ab4d3914
  it('shows the bug launcher on the current page and hides it while a dialog is open', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    const { initMushiSelf } = await freshModule()

    await initMushiSelf()

    // The launcher is this page's button, so the screenshot and URL are this page.
    expect(web.init).toHaveBeenCalledWith(
      expect.objectContaining({
        widget: expect.objectContaining({
          trigger: 'auto',
          hideOnSelector: `${CONSOLE_MODAL_SELECTOR}, [data-report-in-frame]`,
        }),
      }),
    )
    expect(web.instance.setTrigger).not.toHaveBeenCalledWith('hidden')
    expect(web.instance.hide).not.toHaveBeenCalled()

    const help = document.createElement('div')
    help.setAttribute('role', 'dialog')
    help.setAttribute('aria-modal', 'false')
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    const wrap = document.createElement('div')
    const native = document.createElement('dialog')
    native.setAttribute('aria-modal', 'true')
    try {
      document.body.appendChild(help)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(web.instance.hide).not.toHaveBeenCalled()
      help.remove()

      document.body.appendChild(dialog)
      await vi.waitFor(() => expect(web.instance.hide).toHaveBeenCalledTimes(1))
      expect(document.querySelector(CONSOLE_MODAL_SELECTOR)).not.toBeNull()

      // Closed, still mounted, aria-modal left set. The launcher comes back.
      dialog.hidden = true
      await vi.waitFor(() => expect(web.instance.show).toHaveBeenCalledTimes(1))
      expect(dialog.isConnected).toBe(true)
      expect(dialog.getAttribute('aria-modal')).toBe('true')
      expect(document.querySelector(CONSOLE_MODAL_SELECTOR)).toBeNull()

      dialog.hidden = false
      wrap.appendChild(dialog)
      document.body.appendChild(wrap)
      await vi.waitFor(() => expect(web.instance.hide).toHaveBeenCalledTimes(2))
      wrap.hidden = true
      await vi.waitFor(() => expect(web.instance.show).toHaveBeenCalledTimes(2))
      expect(document.querySelector(CONSOLE_MODAL_SELECTOR)).toBeNull()

      // A visibility transition can finish after the class mutation that
      // starts it. No later DOM mutation occurs when computed visibility flips.
      wrap.hidden = false
      await vi.waitFor(() => expect(web.instance.hide).toHaveBeenCalledTimes(3))
      const originalGetComputedStyle = window.getComputedStyle
      let transitionVisible = true
      const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
        if (element === wrap) {
          return {
            display: 'block',
            visibility: transitionVisible ? 'visible' : 'hidden',
          } as CSSStyleDeclaration
        }
        return originalGetComputedStyle(element)
      })
      wrap.classList.add('closing')
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(web.instance.show).toHaveBeenCalledTimes(2)
      transitionVisible = false
      const transitionEnd = new Event('transitionend', { bubbles: true })
      Object.defineProperty(transitionEnd, 'propertyName', { value: 'visibility' })
      wrap.dispatchEvent(transitionEnd)
      await vi.waitFor(() => expect(web.instance.show).toHaveBeenCalledTimes(3))
      expect(document.querySelector(CONSOLE_MODAL_SELECTOR)).toBeNull()
      styleSpy.mockRestore()
      wrap.hidden = true

      document.body.appendChild(native)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(web.instance.hide).toHaveBeenCalledTimes(3)
      native.open = true
      await vi.waitFor(() => expect(web.instance.hide).toHaveBeenCalledTimes(4))
      native.open = false
      await vi.waitFor(() => expect(web.instance.show).toHaveBeenCalledTimes(4))
      expect(native.isConnected).toBe(true)
      expect(native.getAttribute('aria-modal')).toBe('true')
      expect(document.querySelector(CONSOLE_MODAL_SELECTOR)).toBeNull()
    } finally {
      help.remove()
      wrap.remove()
      dialog.remove()
      native.remove()
      document.documentElement.removeAttribute('data-mushi-console-modal')
    }
  })

  describe('the launcher watch', () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
    const launcher = { hide: vi.fn(), show: vi.fn() }
    const added: Element[] = []
    const add = (attrs: Record<string, string>) => {
      const el = document.createElement('div')
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
      document.body.appendChild(el)
      added.push(el)
      return el
    }
    beforeEach(async () => {
      launcher.hide.mockClear()
      launcher.show.mockClear()
      const { watchConsoleModals } = await import('./consoleDialogLauncher')
      watchConsoleModals(launcher)
    })
    afterEach(() => {
      for (const el of added.splice(0)) el.remove()
      document.documentElement.removeAttribute('aria-hidden')
      document.documentElement.removeAttribute('data-mushi-console-modal')
    })

    it('follows a dialog hidden and shown again through <html>', async () => {
      add({ 'aria-modal': 'true' })
      await frame()
      expect(launcher.hide).toHaveBeenCalledTimes(1)
      document.documentElement.setAttribute('aria-hidden', 'true')
      await frame()
      expect(launcher.show).toHaveBeenCalledTimes(1)
      document.documentElement.removeAttribute('aria-hidden')
      await frame()
      expect(launcher.hide).toHaveBeenCalledTimes(2)
    })

    it('looks for dialogs at most once a frame, however many changes the page makes', async () => {
      await frame()
      const look = vi.spyOn(document, 'querySelectorAll')
      const el = add({})
      for (let i = 0; i < 50; i++) {
        el.className = `c${i}`
        await Promise.resolve()
      }
      await frame()
      expect(look.mock.calls.length).toBeGreaterThan(0)
      expect(look.mock.calls.length).toBeLessThan(10)
      look.mockRestore()
    })

    it('asks the widget to move when a toast or the Save bar comes or goes, and not while a dialog is open', async () => {
      await frame()
      const toast = add({ 'data-launcher-clear': 'toast' })
      await frame()
      expect(launcher.show).toHaveBeenCalledTimes(1)
      toast.remove()
      await frame()
      expect(launcher.show).toHaveBeenCalledTimes(2)
      add({ 'aria-modal': 'true' })
      add({ 'data-launcher-clear': 'bar' })
      await frame()
      expect(launcher.hide).toHaveBeenCalledTimes(1)
      expect(launcher.show).toHaveBeenCalledTimes(2)
    })
  })

  it('attributes a later sign-in to the SDK the pre-login call created', async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', 'proj-self')
    vi.stubEnv('VITE_MUSHI_SELF_API_KEY', 'mushi_self_key')
    const { initMushiSelf } = await freshModule()

    const first = initMushiSelf()
    const second = initMushiSelf({ userId: 'user-2' })
    await Promise.all([first, second])

    expect(web.init).toHaveBeenCalledTimes(1)
    expect(web.instance.identify).toHaveBeenCalledWith('user-2', {})
  })
})
