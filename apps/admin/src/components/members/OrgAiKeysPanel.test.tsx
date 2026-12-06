/**
 * FILE: apps/admin/src/components/members/OrgAiKeysPanel.test.tsx
 * PURPOSE: Members › AI keys (lead, 2026-12-05): a team with no apps sees and
 *          removes its shared keys in the console, never only with SQL; the
 *          button for another owner's key says it is tested first; after a
 *          removal the team is told where the same key is still saved.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  data: null as unknown,
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data, loading: false, error: null, reload: mocks.reload }),
}))

import { OrgAiKeysPanel } from './OrgAiKeysPanel'

const ORG = { id: 'o1', name: 'mushi-company', slug: 'mushi-company', apps: 0 }
const key = (over: Record<string, unknown>) => ({
  id: 'k1',
  provider: 'anthropic',
  providerName: 'Anthropic (Claude)',
  label: null,
  keyHint: '…RwAA',
  status: 'active',
  testStatus: 'ok',
  lastTestedAt: null,
  lastError: null,
  scope: 'organization',
  ownedByMe: false,
  removal: 'yes',
  createdAt: null,
  ...over,
})

let container: HTMLDivElement
let root: Root
async function render() {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(OrgAiKeysPanel, { orgId: 'o1' }))))
}
const button = (text: string) => {
  const b = Array.from(document.body.querySelectorAll('button')).filter((x) => x.textContent?.trim() === text).pop()
  if (!b) throw new Error(`no button "${text}"`)
  return b
}

beforeEach(() => {
  mocks.apiFetch.mockReset()
  mocks.reload.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

describe('OrgAiKeysPanel', () => {
  it('a team with no apps and no keys says so, and where keys are added', async () => {
    mocks.data = { organization: ORG, role: 'admin', keys: [] }
    await render()
    expect(container.querySelector('[data-testid="org-ai-keys-empty"]')?.textContent).toBe(
      "mushi-company has no apps and no shared AI keys. Keys are added from an app's Settings, AI keys.",
    )
  })

  it('removes a shared key after confirming, and says where the same key is still saved', async () => {
    mocks.data = { organization: ORG, role: 'admin', keys: [key({})] }
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { removed: true, alsoSavedIn: { places: [{ scope: 'organization', organizationId: 'o2', organizationName: 'kenji', organizationSlug: 'kenji', projectName: null }], hidden: 0 } },
    })
    await render()
    await act(async () => button('Remove').click())
    await act(async () => button('Remove key').click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/org/o1/byok/keys/k1', { method: 'DELETE' })
    const notice = container.querySelector('[data-testid="org-ai-keys-notice"]')!
    expect(notice.textContent).toContain('Anthropic (Claude) key removed. The same key is still saved in kenji.')
    expect(notice.querySelector('a')?.getAttribute('href')).toBe('/organization/members?org=o2&tab=keys')
  })

  it("another owner's key: the button says it is tested first; a refusal is shown as the server says it", async () => {
    mocks.data = { organization: ORG, role: 'admin', keys: [key({ scope: 'universal', removal: 'if_dead' })] }
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'KEY_STILL_WORKS', message: 'Mushi tested this key just now and Anthropic (Claude) accepted it.' } })
    await render()
    await act(async () => button('Remove if it no longer works').click())
    await act(async () => button('Test and remove').click())
    expect(container.querySelector('[data-testid="org-ai-keys-notice"]')?.textContent).toContain('accepted it')
  })

  it('a member sees why there is no button', async () => {
    mocks.data = { organization: ORG, role: 'member', keys: [key({ removal: 'no' })] }
    await render()
    expect(container.textContent).toContain('An owner or admin can remove it.')
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Remove'))).toBe(false)
  })
})
