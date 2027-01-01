/**
 * The read-only MCP address (`/read-only`, ADR 0097 amendment 2026-12-07), driven
 * through the real mcp handler with a read+write key: no write tool is listed or
 * callable there, whatever way the path is spelled. The bare address, including the
 * `/index.html` CloudFront makes of it, still writes.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CHAT_DESCRIPTION_EDITS } from '../../supabase/functions/mcp/chat-descriptions.ts'
import { DEPRECATED_TOOL_ALIASES } from '../../supabase/functions/mcp/feature-groups.ts'
import { CANONICAL_REPORT_STATUSES } from '../../supabase/functions/_shared/report-status.ts'
import { OPEN_REPORT_STATUSES } from '../../supabase/functions/_shared/open-bugs.ts'
import { isOpenReport } from '../../supabase/functions/mcp/report-shapes.ts'

const CATALOG = (
  JSON.parse(readFileSync(resolve(__dirname, '../../supabase/functions/_shared/mcp-discovery-tools.json'), 'utf8')) as {
    tools: Record<string, { description: string }>
  }
).tools
const PROJECT = '1000000a-0000-4000-8000-000000000000'
/** The key's project; null is an account key that reaches several. */
let projectId: string | null = PROJECT
/** What the reports list returns; null answers every API call with a 400. */
let reports: Array<Record<string, unknown>> | null = null

let handler: (req: Request) => Promise<Response>
const apiCalls: string[] = []
const realFetch = globalThis.fetch
const env: Record<string, string> = {
  SUPABASE_URL: 'https://ref.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-for-unit-tests',
  MCP_PUBLIC_BASE_URL: 'https://kensaur.us/mushi-mushi/hosted-mcp',
}

vi.mock('../../supabase/functions/_shared/sentry.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>().catch(() => ({}))),
  withSentry: (_name: string, h: unknown) => h,
  reportError: vi.fn(),
  reportMessage: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/mcp-rate-limit.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  claimMcpToolCallRateLimit: async () => null,
}))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: typeof handler) => {
      handler = h
    },
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/rest/v1/project_api_keys')) {
      return Response.json([{ id: 'k1', project_id: projectId, is_org_scoped: projectId === null, scopes: ['mcp:read', 'mcp:write'], owner_user_id: 'u1' }])
    }
    if (!url.includes('/functions/v1/api/')) return Response.json([])
    apiCalls.push(url)
    // Like the API: an account key must say which project (X-Mushi-Project-Id).
    const named = projectId ?? new Headers(init?.headers).get('X-Mushi-Project-Id')
    const one = reports?.find((r) => url.endsWith(`/v1/admin/reports/${String(r.id)}`))
    if (one && named) return Response.json({ ok: true, data: one })
    if (reports && url.includes('/v1/admin/reports?')) return Response.json({ ok: true, data: { reports, total: reports.length } })
    return Response.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'stub' } }, { status: 400 })
  }) as typeof fetch
  await import('../../supabase/functions/mcp/index.ts')
}, 60_000)

afterAll(() => {
  globalThis.fetch = realFetch
})

const rpc = async (path: string, method: string, params: unknown = {}, key: string | null = 'mushi_unit_test_key') => {
  const res = await handler(
    new Request(`http://edge-runtime.internal/mcp${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-amz-cf-id': 'x', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  )
  return { res, body: (await res.json()) as { result?: { tools?: Array<{ name: string; description: string; annotations: { readOnlyHint?: boolean } }> }; error?: { message: string } } }
}
const WRITE = { name: 'transition_status', arguments: { reportId: '2000000a-0000-4000-8000-000000000000', status: 'fixed' } }

const READ_ONLY = [
  '/read-only', '/read-only/', '/read-only//', '//read-only', '/read-only/index.html', '/READ-ONLY', '/Read-Only/',
  '/read%2Donly', '/%72ead-only', '/%2572ead-only', '/read-only%2F', '/read-only%20', '/read-only;x', '/-read-only', '/read_only', '/anything',
]

describe('the read-only MCP address', () => {
  it.each(READ_ONLY)('%s lists and runs no write tool with a read+write key, even with ?features=all', async (path) => {
    for (const query of ['', '?features=all', '?features=core&read_only=0']) {
      const { body } = await rpc(path + query, 'tools/list')
      expect(body.result!.tools!.length).toBeGreaterThan(3)
      expect(body.result!.tools!.filter((t) => t.annotations.readOnlyHint !== true)).toEqual([])
      const before = apiCalls.length
      const call = await rpc(path + query, 'tools/call', WRITE)
      expect(JSON.stringify(call.body)).toMatch(/requires mcp:write scope|not enabled|unknown tool/i)
      expect(apiCalls.length).toBe(before)
    }
  })

  it('lists the chat tools, not the editor set that asks for a ?features= URL', async () => {
    const names = (await rpc('/read-only', 'tools/list')).body.result!.tools!.map((t) => t.name)
    expect(names).toContain('investigate_app')
    expect(names).not.toContain('enable_toolset')
  })

  // Anthropic's connector directory rejects descriptions that tell Claude which tools to call.
  it.each([
    ['/read-only', 'one project'],
    ['/?features=chat', 'one project'],
    ['/read-only', 'several projects'],
  ])('%s (%s): no tool names a tool that is not listed, or asks to be called first', async (path, reach) => {
    projectId = reach === 'one project' ? PROJECT : null
    const tools = (await rpc(path, 'tools/list')).body.result!.tools!
    projectId = PROJECT
    expect(tools).toHaveLength(reach === 'one project' ? 19 : 21)
    const listed = new Set(tools.map((t) => t.name))
    for (const tool of tools) {
      const text = JSON.stringify(tool)
      const named = (text.match(/[a-z]+(?:_[a-z]+)+/g) ?? []).filter((w) => w in CATALOG || w in DEPRECATED_TOOL_ALIASES)
      expect(named.filter((w) => !listed.has(w)), tool.name).toEqual([])
      expect(tool.description, tool.name).not.toMatch(/\b(call this|use first|use before|use after|at the start of)\b|(^|[.;,] )(then |or )?use [a-z]+_/i)
    }
  })

  it('every chat wording still replaces a passage of the catalog, and an editor connection keeps the catalog text', async () => {
    for (const [name, edits] of Object.entries(CHAT_DESCRIPTION_EDITS)) {
      for (const [from] of edits) expect(CATALOG[name]?.description, name).toContain(from)
    }
    const tools = (await rpc('/?features=all', 'tools/list')).body.result!.tools!
    for (const name of Object.keys(CHAT_DESCRIPTION_EDITS).filter((n) => n !== 'list_projects' && n !== 'get_account_overview')) {
      expect(tools.find((t) => t.name === name)?.description, name).toBe(CATALOG[name].description)
    }
  })

  it('triage_next_steps suggests only tools this connection lists', async () => {
    reports = [
      { id: 'r1', status: 'classified', severity: 'high', title: 'Checkout fails' },
      { id: 'r2', status: 'fixed', title: 'Answered', last_reporter_reply_at: '2026-12-07T00:00:00Z' },
    ]
    const steps = async (path: string) => JSON.stringify((await rpc(path, 'tools/call', { name: 'triage_next_steps', arguments: {} })).body.result)
    const listed = (await rpc('/read-only', 'tools/list')).body.result!.tools!.map((t) => t.name)
    const chat = await steps('/read-only')
    const editor = await steps('/')
    reports = null
    expect(chat).toContain('Checkout fails')
    expect((chat.match(/[a-z]+(?:_[a-z]+)+/g) ?? []).filter((w) => w in CATALOG && !listed.includes(w))).toEqual([])
    expect(editor).toContain('reply_to_reporter')
  })

  // An editor on the default tools followed the step and got "tool disabled" (2027-01-01).
  it('the default editor tools lead from "fix the worst bug" to get_fix_context', async () => {
    const text = async (name: string, args: unknown) =>
      ((await rpc('/', 'tools/call', { name, arguments: args })).body.result as unknown as { content: Array<{ text: string }> }).content[0]!.text
    reports = [
      { id: 'r1', status: 'classified', severity: 'low', title: 'Typo' },
      { id: 'r2', status: 'reopened', severity: 'critical', title: 'Checkout fails' },
      { id: 'r3', status: 'fixed', title: 'Answered', last_reporter_reply_at: '2026-12-07T00:00:00Z' },
    ]
    const steps = await text('triage_next_steps', {})
    reports = null
    const listed = (await rpc('/', 'tools/list')).body.result!.tools!.map((t) => t.name)
    const tools = [...steps.matchAll(/"tool": ?"([a-z_]+)"/g)].map((m) => m[1]!)
    expect(tools).toEqual(['get_report_detail', 'get_fix_context', 'get_fix_context'])
    expect(tools.filter((t) => !listed.includes(t))).toEqual([])
    expect(steps.indexOf('Checkout fails')).toBeLessThan(steps.indexOf('Typo'))
    expect(apiCalls.some((u) => u.includes('status=open&sort=severity'))).toBe(true)
    expect(await text('use_mushi', { intent: 'fix the worst bug of this app' })).toContain('Call `triage_next_steps` to get started.')
  })

  // An account connection has no project of its own: a step without it asked for one (2027-01-01).
  it('on an account connection, a step can be called exactly as it is returned', async () => {
    projectId = null
    reports = [{ id: '55555555-5555-4555-8555-000000000001', status: 'classified', severity: 'high', title: 'Checkout fails' }]
    try {
      const call = async (name: string, args: unknown) =>
        (await rpc('/', 'tools/call', { name, arguments: args })).body.result as unknown as { isError?: boolean; content: Array<{ text: string }> }
      const first = await call('triage_next_steps', { projectId: PROJECT })
      expect(first.isError, first.content[0]!.text).toBeFalsy()
      const step = JSON.parse(/"args": ?(\{[^}]*\})/.exec(first.content[0]!.text)![1]!) as Record<string, string>
      expect(step).toEqual({ reportId: '55555555-5555-4555-8555-000000000001', projectId: PROJECT })
      expect((await call('get_fix_context', step)).isError).toBeFalsy()
    } finally {
      projectId = PROJECT
      reports = null
    }
  })

  // Two serious bugs were on Home and not in the steps: each side had its own list of open statuses (2027-01-01).
  it('the steps count the same statuses as open as Home does', () => {
    const open = CANONICAL_REPORT_STATUSES.filter((status) => isOpenReport({ status }))
    expect([...open].sort()).toEqual([...OPEN_REPORT_STATUSES].sort())
  })

  // The answer used to be a JSON string of a whole tool result inside the text (2026-12-20).
  it('use_mushi answers in plain text, for the intent the sentence means', async () => {
    const ask = async (intent: string) => {
      const { body } = await rpc('/?features=all', 'tools/call', { name: 'use_mushi', arguments: { intent } })
      return (body.result as unknown as { content: Array<{ text: string }> }).content[0].text
    }
    expect(await ask('set up Mushi')).toMatch(/^## Mushi Mushi — Set up/)
    expect(await ask('fix login, it is broken')).toMatch(/^## Mushi Mushi — Fix a bug/)
    expect(await ask('check that the fix worked')).toContain('get_fix_verification')
  })

  it('introduces itself with the chat instructions', async () => {
    const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'unit', version: '1' } }
    const text = async (path: string) => JSON.stringify((await rpc(path, 'initialize', init)).body.result)
    expect(await text('/read-only')).toContain('This connection only reads.')
    expect(await text('/')).not.toContain('This connection only reads.')
  })

  it('the metadata its 401 points at is served, and names this address', async () => {
    const res = await handler(
      new Request('http://edge-runtime.internal/mcp/read-only/.well-known/oauth-protected-resource', { headers: { 'x-amz-cf-id': 'x' } }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      resource: 'https://kensaur.us/mushi-mushi/hosted-mcp/read-only',
      authorization_servers: ['https://kensaur.us/mushi-mushi/hosted-mcp'],
      scopes_supported: ['mcp:read'],
    })
  })

  it('its 401 asks for mcp:read and points at its own metadata', async () => {
    const { res } = await rpc('/read-only', 'initialize', {}, null)
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://kensaur.us/mushi-mushi/hosted-mcp/read-only/.well-known/oauth-protected-resource", scope="mcp:read"',
    )
  })
})

describe('addresses already in use keep working', () => {
  it.each(['', '/', '/index.html', '/index.html?features=core'])('"%s" still lists and runs write tools', async (path) => {
    const names = (await rpc(path, 'tools/list')).body.result!.tools!.map((t) => t.name)
    expect(names).toContain('transition_status')
    const before = apiCalls.length
    await rpc(path, 'tools/call', WRITE)
    expect(apiCalls.length).toBeGreaterThan(before)
  })

  it.each(['/index.html?read_only=1', '/?features=chat'])('%s is still read-only', async (path) => {
    const { body } = await rpc(path, 'tools/list')
    expect(body.result!.tools!.filter((t) => t.annotations.readOnlyHint !== true)).toEqual([])
    const { res } = await rpc(path, 'initialize', {}, null)
    expect(res.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource?read_only=1", scope="mcp:read"')
  })
})
