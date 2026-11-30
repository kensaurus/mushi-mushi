/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/integrations/SentrySecretMissingPanel.test.tsx
 * PURPOSE: "Fix it for me" asks the server to make and save the Sentry webhook
 *          secret. Success (or a secret already saved) hides the panel; a
 *          failure shows one line and the manual steps.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetchMutate: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { SentrySecretMissingPanel } from './SentrySecretMissingPanel'

const SETUP_PATH = '/v1/admin/integrations/platform/sentry/webhook-secret/setup'

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))
}

describe('SentrySecretMissingPanel', () => {
  let container: HTMLDivElement
  let root: Root
  const onSecretSaved = vi.fn()
  const onChanged = vi.fn()
  const onPasteSecret = vi.fn()

  beforeEach(() => {
    api.apiFetchMutate.mockReset()
    onSecretSaved.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(canManage = true): Promise<void> {
    await act(async () => {
      root.render(
        createElement(SentrySecretMissingPanel, {
          orgSlug: 'acme',
          autoImportOn: false,
          canManage,
          onPasteSecret,
          onChanged,
          onSecretSaved,
        }),
      )
      await flush()
    })
  }

  async function clickFix(): Promise<void> {
    await act(async () => {
      buttonByText(container, 'Fix it for me')!.click()
      await flush()
    })
  }

  it('offers one main action with the plain explanation, manual steps folded away', async () => {
    await render()
    expect(container.textContent).toContain(
      'Mushi Mushi can set this up for you using your Sentry token. It makes a new secret for the integration that sends these alerts.',
    )
    expect(buttonByText(container, 'Fix it for me')).toBeDefined()
    expect(container.querySelector('[data-testid="mushi-sentry-secret-manual"]')).toBeNull()
  })

  it('calls the setup route and tells the card on success', async () => {
    api.apiFetchMutate.mockResolvedValueOnce({ ok: true })
    await render()
    await clickFix()
    expect(api.apiFetchMutate).toHaveBeenCalledTimes(1)
    expect(api.apiFetchMutate.mock.calls[0][0]).toBe(SETUP_PATH)
    expect((api.apiFetchMutate.mock.calls[0][1] as { method: string }).method).toBe('POST')
    expect(onSecretSaved).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="mushi-sentry-secret-fix-error"]')).toBeNull()
  })

  it('treats a secret saved meanwhile as done', async () => {
    api.apiFetchMutate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'SECRET_ALREADY_SET', message: 'This project already has a webhook secret.' },
    })
    await render()
    await clickFix()
    expect(onSecretSaved).toHaveBeenCalledTimes(1)
  })

  it('on failure shows one line and reveals the manual steps', async () => {
    api.apiFetchMutate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'SENTRY_INTEGRATION_NOT_FOUND', message: 'No Sentry internal integration sends alerts to this project.' },
    })
    await render()
    await clickFix()
    expect(onSecretSaved).not.toHaveBeenCalled()
    const line = container.querySelector('[data-testid="mushi-sentry-secret-fix-error"]')
    expect(line?.textContent).toContain('No Sentry internal integration sends alerts to this project.')
    expect(container.querySelector('[data-testid="mushi-sentry-secret-manual"]')).not.toBeNull()
    expect(buttonByText(container, 'Turn on automatic import')).toBeDefined()
    expect(buttonByText(container, 'Paste the secret')).toBeDefined()
  })

  it('shows no fix button to members who cannot change credentials', async () => {
    await render(false)
    expect(buttonByText(container, 'Fix it for me')).toBeUndefined()
    expect(container.textContent).toContain('Ask a team owner or admin')
  })
})
