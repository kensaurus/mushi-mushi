/**
 * setup_options / propose_setup (ADR 0170): one only reads, the other only asks. No tool applies a
 * plan, so an agent that has every scope still needs the person's press in the console.
 */
import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'
import { TOOL_CATALOG } from '../catalog.js'

const API = 'https://api.test.mushimushi.dev'
const PROJECT_ID = '1000000a-0000-4000-8000-000000000000'
const PATH = `/v1/admin/projects/${PROJECT_ID}/setup`

async function connect() {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const stub = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', path: url.replace(API, ''), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ ok: true, data: { url: 'https://example.com/approvals?id=x' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const server = createMushiServer({ version: '0.0.0-test', apiEndpoint: API, apiKey: 'TEST-FIXTURE-NOT-A-REAL-SECRET', projectId: PROJECT_ID, fetch: stub })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'setup-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(b), client.connect(a)])
  return { calls, client }
}

describe('one prompt setup tools', () => {
  it('reads the options and sends the plan as it was given', async () => {
    const { calls, client } = await connect()
    const plan = { wish: 'Bottom left, please', changes: [{ set: 'button.corner', to: 'bottom-left', why: 'The chat is on the right' }] }
    expect((await client.callTool({ name: 'setup_options', arguments: {} })).isError).toBeFalsy()
    const res = await client.callTool({ name: 'propose_setup', arguments: plan })
    expect(calls).toEqual([
      { method: 'GET', path: PATH, body: undefined },
      { method: 'POST', path: PATH, body: plan },
    ])
    expect(JSON.stringify(res.content)).toContain('approvals?id=x')
    await client.close()
  })

  it('refuses an empty plan before calling the api', async () => {
    const { calls, client } = await connect()
    expect((await client.callTool({ name: 'propose_setup', arguments: { wish: 'x', changes: [] } })).isError).toBe(true)
    expect(calls).toHaveLength(0)
    await client.close()
  })

  it('no tool approves, presses or undoes anything', () => {
    expect(TOOL_CATALOG.map((t) => t.name).filter((n) => /approve_(request|plan|setup)|apply_setup|undo_setup|press/.test(n))).toEqual([])
  })
})
