/**
 * merge_fix and dispatch_fix from an API key wait for a person's OK (ADR
 * 0088): the API answers 409 APPROVAL_REQUIRED and nothing runs. The stdio
 * server turns that into a normal result (not an error) carrying the
 * approval and its console link, valid against the tools' output schemas,
 * and get_approval reads the request back. A key without the fixes:* scope
 * still gets the API's error. The hosted transport serves get_approval from
 * its manifest and does the same mapping (functions/mcp/person-gate.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'
import { TOOL_CATALOG } from '../catalog.js'
import { TOOL_FEATURE_MAP } from '../feature-groups.js'
import { unwrapUntrustedJson } from '../wrap-untrusted.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever JSON the tool returned
const toolJson = (text: string): any => unwrapUntrustedJson(text)

const API_ENDPOINT = 'https://api.test.mushimushi.dev'
const API_KEY = 'TEST-FIXTURE-NOT-A-REAL-SECRET'
const PROJECT_ID = '1000000a-0000-4000-8000-000000000000'
const FIX = '3000000f-0000-4000-8000-0000000000aa'
const REPORT = '11111111-1111-4111-8111-111111111111'
const APPROVAL = {
  id: '9000000f-0000-4000-8000-0000000000aa',
  kind: 'fix_merge',
  status: 'pending',
  summary: 'Merge PR #195 in acme/app',
  url: 'https://console.test/mushi-mushi/admin/approvals?id=9000000f-0000-4000-8000-0000000000aa',
  expiresAt: '2026-12-03T00:00:00.000Z',
}

type Reply = { status: number; body: unknown }

async function connect(reply: (url: string, init?: RequestInit) => Reply) {
  const calls: Array<{ url: string; method: string }> = []
  const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: url.replace(API_ENDPOINT, ''), method: init?.method ?? 'GET' })
    const r = reply(url, init)
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const server = createMushiServer({ version: '0.0.0-test', apiEndpoint: API_ENDPOINT, apiKey: API_KEY, projectId: PROJECT_ID, fetch: fetchStub })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'approval-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { client, calls }
}

const approvalRequired = (approval: Record<string, unknown>): Reply => ({
  status: 409,
  body: {
    ok: false,
    error: { code: 'APPROVAL_REQUIRED', message: 'A person must OK this before Mushi will merge this pull request.' },
    data: { status: 'approval_required', approval },
  },
})

describe("merge_fix / dispatch_fix wait for a person's OK", () => {
  it('merge_fix: a 409 APPROVAL_REQUIRED is a normal result with the console link, not an error', async () => {
    const { client, calls } = await connect(() => approvalRequired(APPROVAL))
    const res = await client.callTool({ name: 'merge_fix', arguments: { fixId: FIX } })
    expect(calls).toEqual([{ url: `/v1/admin/fixes/${FIX}/merge`, method: 'POST' }])
    expect(res.isError).toBeFalsy()
    const data = res.structuredContent as Record<string, any>
    expect(data.status).toBe('approval_required')
    expect(data.approval).toEqual(APPROVAL)
    expect(data.message).toContain(APPROVAL.url)
    expect(data.message).toContain('Nothing has run yet')
    expect(data.message).toContain('get_approval')
    await client.close()
  })

  it('dispatch_fix: the same, with no fixId until a person approves', async () => {
    const dispatch = { ...APPROVAL, kind: 'fix_dispatch', summary: 'Start a fix agent on report 11111111' }
    const { client } = await connect(() => approvalRequired(dispatch))
    const res = await client.callTool({ name: 'dispatch_fix', arguments: { reportId: REPORT } })
    expect(res.isError).toBeFalsy()
    const data = res.structuredContent as Record<string, any>
    expect(data).toMatchObject({ status: 'approval_required', approval: dispatch })
    expect(data.fixId).toBeUndefined()
    expect(data.message).toContain('start this fix agent')
    await client.close()
  })

  it('a key without fixes:merge still gets the API error, with the message that says how to add it', async () => {
    const message = 'This API key has "mcp:write" but merging a fix needs "fixes:merge", which mcp:write does not include.'
    const { client } = await connect(() => ({ status: 403, body: { ok: false, error: { code: 'INSUFFICIENT_SCOPE', message } } }))
    const res = await client.callTool({ name: 'merge_fix', arguments: { fixId: FIX } })
    expect(res.isError).toBe(true)
    const text = (res.content as Array<{ text: string }>)[0]!.text
    expect(text).toContain('INSUFFICIENT_SCOPE')
    expect(text).toContain('fixes:merge')
    await client.close()
  })

  it('a 409 without an approval (a merge gate) stays an error', async () => {
    const { client } = await connect(() => ({ status: 409, body: { ok: false, error: { code: 'REVIEW_HOLD', message: 'held' } } }))
    const res = await client.callTool({ name: 'merge_fix', arguments: { fixId: FIX } })
    expect(res.isError).toBe(true)
    await client.close()
  })
})

describe('get_approval', () => {
  it('is a read-only tool in the fixes group', () => {
    const spec = TOOL_CATALOG.find((t) => t.name === 'get_approval')
    expect(spec?.scope).toBe('mcp:read')
    expect(spec?.hints.readOnly).toBe(true)
    expect(TOOL_FEATURE_MAP['get_approval']).toBe('fixes')
  })

  it('GETs the approval by id', async () => {
    const decided = { ...APPROVAL, status: 'approved', result: { merged: true, sha: 'abc' } }
    const { client, calls } = await connect(() => ({ status: 200, body: { ok: true, data: { approval: decided } } }))
    const res = await client.callTool({ name: 'get_approval', arguments: { approvalId: APPROVAL.id } })
    expect(calls).toEqual([{ url: `/v1/admin/approvals/${APPROVAL.id}`, method: 'GET' }])
    expect(res.isError).toBeFalsy()
    expect(toolJson((res.content as Array<{ text: string }>)[0]!.text)).toEqual({ approval: decided })
    await client.close()
  })

  it('merge_fix and dispatch_fix say a person approves and name their scope', () => {
    const merge = TOOL_CATALOG.find((t) => t.name === 'merge_fix')!.description
    const dispatch = TOOL_CATALOG.find((t) => t.name === 'dispatch_fix')!.description
    expect(merge).toContain('approval_required')
    expect(merge).toContain('fixes:merge')
    expect(dispatch).toContain('approval_required')
    expect(dispatch).toContain('fixes:dispatch')
  })
})
