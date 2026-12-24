// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * The Action sends its API key to `api-endpoint` on every request. Plain http:// to another
 * machine is refused before any request (the CLI and the MCP server's rule); a private-network
 * address needs MUSHI_ALLOW_INSECURE_HTTP=1 and warns.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { insecureEndpointReason } from './endpoint-safety.js'

const inputs: Record<string, string> = {}
const failed: string[] = []
const warned: string[] = []
vi.mock('@actions/core', () => ({
  getInput: (name: string) => inputs[name] ?? '',
  setFailed: (m: string) => void failed.push(m),
  warning: (m: string) => void warned.push(m),
  info: () => undefined,
  setOutput: () => undefined,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  failed.length = 0
  warned.length = 0
  delete process.env.MUSHI_ALLOW_INSECURE_HTTP
})

/** Run the Action's entry with these inputs; returns the URLs it fetched. */
async function runAction(endpoint: string): Promise<string[]> {
  Object.assign(inputs, { 'api-key': 'mushi_test_key_0123456789', 'project-id': 'p1', 'api-endpoint': endpoint, command: 'check-coverage' }) // gitleaks:allow
  const seen: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    seen.push(String(url))
    return new Response(JSON.stringify({ ok: true, data: { total: 0, byStatus: {} } }), { status: 200 })
  })
  await import('./cli.js')
  await new Promise((r) => setTimeout(r, 20))
  return seen
}

it('says the key is not the problem when a request is not accepted on the way', async () => {
  Object.assign(inputs, { 'api-key': 'mushi_test_key_0123456789', 'project-id': 'p1', 'api-endpoint': 'https://refused.example.com/api', command: 'query', question: 'q' }) // gitleaks:allow
  vi.stubGlobal('fetch', async () => new Response('<html></html>', { status: 403, headers: { 'content-type': 'text/html' } }))
  await import('./cli.js')
  await vi.waitFor(() => expect(failed[0]).toContain('Your key is not the problem.'))
})

describe('the Action sends its key only over https, or plain http to the runner itself', () => {
  it.each(['http://api.example.com/functions/v1/api', 'http://203.0.113.5/api', 'http://localhost.evil.test/api', 'http://mushi.localhost/api'])(
    'refuses %s before any request',
    async (endpoint) => {
      expect(await runAction(endpoint)).toEqual([])
      expect(failed[0]).toMatch(/api-endpoint must use https:\/\//)
    },
  )

  it('refuses a private-network address unless the job sets MUSHI_ALLOW_INSECURE_HTTP=1, then warns', async () => {
    const lan = 'http://host.docker.internal:54321/functions/v1/api'
    expect(await runAction(lan)).toEqual([])
    expect(failed[0]).toMatch(/MUSHI_ALLOW_INSECURE_HTTP=1/)
    failed.length = 0
    vi.resetModules()
    process.env.MUSHI_ALLOW_INSECURE_HTTP = '1'
    expect((await runAction(lan)).length).toBeGreaterThan(0)
    expect(warned[0]).toMatch(/over plain http:\/\//)
  })

  it('sends to https and to the runner itself', async () => {
    for (const endpoint of ['https://xyz.supabase.co/functions/v1/api', 'http://127.0.0.1:54321/functions/v1/api', 'http://[::1]:54321/api']) {
      vi.resetModules()
      expect((await runAction(endpoint)).length, endpoint).toBeGreaterThan(0)
      expect(failed, endpoint).toEqual([])
    }
  })
})

describe('insecureEndpointReason', () => {
  it('never allows a public host, switch or not, and does not offer the switch', () => {
    for (const url of ['http://api.example.com', 'http://8.8.8.8/api', 'http://172.32.0.1/api', 'http://192.169.0.1/api']) {
      const r = insecureEndpointReason(url, { MUSHI_ALLOW_INSECURE_HTTP: '1' })
      expect(r.reason, url).toMatch(/must use https/)
      expect(r.reason, url).not.toMatch(/MUSHI_ALLOW_INSECURE_HTTP/)
    }
    expect(insecureEndpointReason('not a url', {}).reason).toMatch(/not a URL/)
    expect(insecureEndpointReason('http://10.0.0.5/api', { MUSHI_ALLOW_INSECURE_HTTP: 'true' }).reason).toMatch(/must use https/)
  })
})
