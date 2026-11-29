/**
 * FILE: langfuse-probe-auth.test.ts
 * PURPOSE: The Langfuse health check must prove the keys work. It called
 *          /api/public/health, which needs no auth, so keys deleted in the
 *          2026-11-28 US→JP move read "ok" for glot.it and mushi-mushi while
 *          Langfuse refused every trace with 401. It now calls
 *          /api/public/projects (Basic auth), and a 401/403 is "down" with a
 *          reason naming the host. Also: the host follows the tracer's rule
 *          (LANGFUSE_BASE_URL, then LANGFUSE_HOST).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const GOOD = `Basic ${btoa('pk-lf-good:sk-lf-good')}`

/** Langfuse as it behaves: health answers anyone; projects only the right key pair. */
function fakeLangfuse() {
  const calls: string[] = []
  const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    calls.push(`${u.host}${u.pathname}`)
    if (u.pathname === '/api/public/health') return new Response('{"status":"OK"}', { status: 200 })
    if (u.pathname === '/api/public/projects') {
      const auth = new Headers(init?.headers).get('Authorization')
      return auth === GOOD ? new Response('{"data":[{"id":"p"}]}', { status: 200 }) : new Response('{"message":"Unauthorized"}', { status: 401 })
    }
    return new Response('not found', { status: 404 })
  })
  return { fetchFn, calls }
}

async function probeWith(env: Record<string, string>) {
  vi.resetModules()
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })
  const lf = fakeLangfuse()
  vi.stubGlobal('fetch', lf.fetchFn)
  const { probeIntegration } = await import('../../supabase/functions/_shared/integration-probes.ts')
  const r = await probeIntegration('langfuse', {} as never, {})
  return { r, calls: lf.calls }
}

afterEach(() => vi.unstubAllGlobals())

describe('langfuse probe', () => {
  it('reads keys the host rejects as down, with a reason, never ok', async () => {
    const { r, calls } = await probeWith({ LANGFUSE_PUBLIC_KEY: 'pk-lf-deleted', LANGFUSE_SECRET_KEY: 'sk-lf-deleted', LANGFUSE_BASE_URL: 'https://jp.cloud.langfuse.com' })
    expect(r.status).toBe('down')
    expect(r.httpStatus).toBe(401)
    expect(r.detail).toMatch(/Keys rejected for this host \(https:\/\/jp\.cloud\.langfuse\.com, HTTP 401\)/)
    expect(calls).toEqual(['jp.cloud.langfuse.com/api/public/projects'])
  })

  it('reads keys the host accepts as ok', async () => {
    const { r } = await probeWith({ LANGFUSE_PUBLIC_KEY: 'pk-lf-good', LANGFUSE_SECRET_KEY: 'sk-lf-good', LANGFUSE_BASE_URL: 'https://jp.cloud.langfuse.com' })
    expect(r.status).toBe('ok')
    expect(r.detail).toBe('')
  })

  it('probes the host the tracer uses: LANGFUSE_HOST when LANGFUSE_BASE_URL is unset', async () => {
    const { calls } = await probeWith({ LANGFUSE_PUBLIC_KEY: 'pk-lf-good', LANGFUSE_SECRET_KEY: 'sk-lf-good', LANGFUSE_HOST: 'https://jp.cloud.langfuse.com/' })
    expect(calls).toEqual(['jp.cloud.langfuse.com/api/public/projects'])
  })

  it('maps 403 to down and other errors to degraded', async () => {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: () => undefined } })
    const { langfuseProbeVerdict } = await import('../../supabase/functions/_shared/integration-probes.ts')
    expect(langfuseProbeVerdict(403, 'https://cloud.langfuse.com').status).toBe('down')
    expect(langfuseProbeVerdict(500, 'https://cloud.langfuse.com')).toEqual({ status: 'degraded', detail: 'HTTP 500' })
    expect(langfuseProbeVerdict(200, 'https://cloud.langfuse.com')).toEqual({ status: 'ok', detail: '' })
  })
})
