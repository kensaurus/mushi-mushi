/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch: api.apiFetch }))
import { useFreshScreenshot } from './useFreshScreenshot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Shot({ id, url }: { id: string; url: string }) {
  const { src, onError } = useFreshScreenshot(id, url)
  return src ? createElement('img', { src, onError, alt: 'shot' }) : null
}

const host = document.createElement('div')
document.body.appendChild(host)
const root = createRoot(host)
afterEach(() => api.apiFetch.mockReset())

describe('a screenshot whose link has expired', () => {
  it('reads the report once for a fresh link, then gives up', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { screenshot_url: 'https://x.supabase.co/storage/v1/object/sign/screenshots/p/a.png?token=fresh' } })
    await act(async () => root.render(createElement(Shot, { id: 'r1', url: 'https://x.supabase.co/storage/v1/object/sign/screenshots/p/a.png?token=expired' })))
    const img = () => host.querySelector('img')!
    await act(async () => img().dispatchEvent(new Event('error')))
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
    expect(api.apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1?seen=0', { cache: 'no-store' })
    expect(img().getAttribute('src')).toContain('token=fresh')
    // The fresh link fails too: no loop.
    await act(async () => img().dispatchEvent(new Event('error')))
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the old picture when the report cannot be read', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND' } })
    await act(async () => root.render(createElement(Shot, { id: 'r2', url: 'https://x/expired.png' })))
    await act(async () => host.querySelector('img')!.dispatchEvent(new Event('error')))
    expect(host.querySelector('img')!.getAttribute('src')).toBe('https://x/expired.png')
  })
})
