/**
 * get_backend_health needs a console session: its routes read the linked
 * database's schema, advisors and logs, and take no API key. The stdio server
 * only ever holds a key, so the tool says so instead of returning the refusals
 * as if they were the backend's health (2026-12-23).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import { createMushiServer } from '../server.js'

const PROJECT_ID = '1000000a-0000-4000-8000-000000000000'

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('get_backend_health with an API key', () => {
  it('is an error that names the console and the tool a key can use, and asks nothing', async () => {
    const fetchStub = vi.fn()
    const server = createMushiServer({
      version: '0.0.0-test',
      apiEndpoint: 'https://api.test.mushimushi.dev',
      apiKey: 'TEST-FIXTURE-NOT-A-REAL-SECRET',
      projectId: PROJECT_ID,
      fetch: fetchStub as unknown as typeof fetch,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'backend-health-test', version: '0.0.0' }, { capabilities: {} })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const res = await client.callTool({ name: 'get_backend_health', arguments: {} })
      expect(res.isError).toBe(true)
      const text = (res.content as Array<{ text: string }>)[0]!.text
      expect(text).toContain('CONSOLE_SIGN_IN_REQUIRED')
      expect(text).toContain('run_fullstack_audit')
      expect(fetchStub).not.toHaveBeenCalled()
    } finally {
      await client.close().catch(() => {})
    }
  })

  it('names a tool the same key may call', () => {
    expect(refusalOf({ method: 'POST', path: '/v1/admin/projects/{}/audit', scopes: ['mcp:read'] })).toBeNull()
  })
})
