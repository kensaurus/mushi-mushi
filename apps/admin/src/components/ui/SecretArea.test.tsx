/**
 * @vitest-environment jsdom
 *
 * The console reports its own bugs with a screenshot: every secret it shows
 * sits inside [data-auth-token], which the widget leaves out.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const SECRET = 'shown-once-value'
const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn(), invalidateApiCache: vi.fn() }))
vi.mock('../../lib/supabase', () => api)
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../../lib/mfa', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), startEnrolment: async () => ({ ok: true, enrolment: { factorId: 'f', qrCode: 'data:image/svg+xml,shown-once-value', secret: 'shown-once-value' } }) }))

import { mushiSelfBlockSelectors } from '../../lib/mushi-self'
import { IdentitySecretCard } from '../IdentitySecretCard'
import { OpsKeyRow } from '../ops/OpsKeyRow'
import { RevealedKeyCard } from '../RevealedKeyCard'
import { TwoStepEnrol } from '../security/TwoStepSetup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })

async function outsideTheMark(el: ReactElement, press?: RegExp): Promise<{ inside: number; outside: string }> {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(createElement(MemoryRouter, null, el)))
  await settle()
  if (press) {
    act(() => [...host.querySelectorAll('button')].find((b) => press.test(b.textContent ?? ''))!.click())
    await settle()
  }
  const inside = [...host.querySelectorAll('[data-auth-token]')].filter((e) => e.outerHTML.includes(SECRET)).length
  host.querySelectorAll('[data-auth-token]').forEach((e) => e.remove())
  const outside = host.innerHTML
  act(() => root.unmount())
  host.remove()
  return { inside, outside }
}

it('the console\'s widget blocks the mark', () => {
  expect(mushiSelfBlockSelectors).toContain('[data-auth-token]')
})

it('a new API key', async () => {
  const out = await outsideTheMark(createElement(RevealedKeyCard, { projectId: 'p', projectName: 'App', apiKey: SECRET, scopes: ['mcp:read'], onDismiss: () => {} }))
  expect(out.inside).toBeGreaterThan(0)
  expect(out.outside).not.toContain(SECRET)
})

it('the ops key and its snippets', async () => {
  api.apiFetchMutate.mockResolvedValue({ ok: true, data: { key: SECRET } })
  const out = await outsideTheMark(createElement(OpsKeyRow, { projectId: 'p', projectName: 'App' }), /Create ops key/)
  expect(out.inside).toBeGreaterThan(0)
  expect(out.outside).not.toContain(SECRET)
})

it('the two-step setup code, as a picture and as text', async () => {
  const out = await outsideTheMark(createElement(TwoStepEnrol, { onDone: () => {} }))
  expect(out.inside).toBeGreaterThan(0)
  expect(out.outside).not.toContain(SECRET)
})

it('the identity signing secret and its env block', async () => {
  api.apiFetch.mockImplementation(async (_path: string, init?: RequestInit) => (init?.method && init.method !== 'GET' ? { ok: true, data: { secret: SECRET } } : { ok: true, data: { configured: false } }))
  const out = await outsideTheMark(createElement(IdentitySecretCard, { projectId: 'p' }), /Generate secret/)
  expect(out.inside).toBeGreaterThan(0)
  expect(out.outside).not.toContain(SECRET)
})
