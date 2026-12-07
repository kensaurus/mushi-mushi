/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/userRetry.test.tsx
 * PURPOSE: MB-089: while a failed read waits out its backoff, the shared error card's Retry button
 *          sends a real request, and an automatic reload() of the same hook does not.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: 'test-token', expires_at: 9_999_999_999 } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))
vi.mock('@sentry/react', () => ({ addBreadcrumb: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('./env', () => ({
  RESOLVED_API_URL: 'https://api.test',
  RESOLVED_SUPABASE_URL: 'https://supabase.test',
  RESOLVED_SUPABASE_ANON_KEY: 'anon',
}))

import { ErrorAlert } from '../components/ui/misc'
import { usePageData } from './usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const down = () => new Response(JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: 'unavailable' } }), { status: 503 })
const fine = () => new Response(JSON.stringify({ ok: true, data: { n: 1 } }), { status: 200 })

let root: Root
let host: HTMLDivElement
let reload: () => void = () => {}

function Panel() {
  const page = usePageData<{ n: number }>('/v1/admin/user-retry')
  reload = page.reload
  if (page.error) return <ErrorAlert message={page.error} onRetry={page.reload} />
  return <p data-testid="value">{page.data ? `n=${page.data.n}` : 'loading'}</p>
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('Retry sends a request during the wait; an automatic reload does not', async () => {
  const answers = [down(), fine()]
  const fetchMock = vi.fn(async () => answers.shift()!)
  vi.stubGlobal('fetch', fetchMock)
  act(() => root.render(<Panel />))
  await settle()
  expect(host.textContent).toContain('unavailable')
  expect(fetchMock).toHaveBeenCalledTimes(1)

  act(() => reload())
  await settle()
  expect(fetchMock).toHaveBeenCalledTimes(1)

  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!
  act(() => button.click())
  await settle()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(host.textContent).toBe('n=1')
})
