/**
 * FILE: packages/mcp/src/__tests__/tool-discovery.test.ts
 * PURPOSE: ADR 0075 §8 on the stdio server: the core toolset is the default,
 *          find_tools searches the tools that are off, enable_toolset turns a
 *          group on and tells the client its tool list changed, and a tool
 *          call with no project picks the project for the folder's git remote.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { createMushiServer, type MushiServerConfig } from '../server.js'
import { DEFAULT_FEATURE_GROUPS, PRESET_TOOLS, TOOL_FEATURE_MAP } from '../feature-groups.js'

const API = 'https://api.test.mushimushi.dev'
const APP_A = '11111111-1111-4111-8111-111111111111'
const APP_B = '22222222-2222-4222-8222-222222222222'

let client: Client | null = null

afterEach(async () => {
  await client?.close()
  client = null
})

interface Call {
  url: string
  projectHeader: string | null
}

/** A fetch that answers account-overview with two projects and every other path with an empty list. */
function stubFetch(calls: Call[], overview: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({ url, projectHeader: headers.get('X-Mushi-Project-Id') })
    const data = url.endsWith('/v1/admin/mcp/account-overview') ? overview : { reports: [], total: 0 }
    return new Response(JSON.stringify({ ok: true, data }), { status: 200 })
  }) as typeof fetch
}

async function connect(config: Partial<MushiServerConfig>): Promise<{ c: Client; changes: () => number }> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    features: DEFAULT_FEATURE_GROUPS,
    fetch: (async () => {
      throw new Error('no API call expected')
    }) as typeof fetch,
    ...config,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'tool-discovery-test', version: '0.0.0' }, { capabilities: {} })
  let changed = 0
  c.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    changed++
  })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  client = c
  return { c, changes: () => changed }
}

function json(res: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
  return JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>
}

/** Reports come back wrapped as untrusted data, so only check the call succeeded. */
function ok(res: Awaited<ReturnType<Client['callTool']>>): void {
  expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('the core toolset default', () => {
  it('lists exactly the core preset on a project-bound connection', async () => {
    const { c } = await connect({ projectId: APP_A })
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual([...(PRESET_TOOLS.core ?? [])].sort())
    expect(names.length).toBeLessThanOrEqual(14)
  })

  it('keeps the project pickers on when no MUSHI_PROJECT_ID is set', async () => {
    const { c } = await connect({})
    const names = (await c.listTools()).tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['list_projects', 'get_account_overview', 'find_tools']))
  })
})

describe('find_tools', () => {
  it('finds a tool that is off and names its toolset', async () => {
    const { c } = await connect({ projectId: APP_A })
    const out = json(await c.callTool({ name: 'find_tools', arguments: { query: 'qa story run' } }))
    const tools = out.tools as Array<{ name: string; toolset: string; enabled: boolean; description: string }>
    const run = tools.find((t) => t.name === 'run_qa_story')
    expect(run).toMatchObject({ toolset: 'qa', enabled: false })
    expect(run!.description.length).toBeLessThanOrEqual(160)
    expect(out.next).toContain('enable_toolset')
  })

  it('never offers a tool the key scope does not grant', async () => {
    const { c } = await connect({ projectId: APP_A, scopes: ['mcp:read'] })
    const out = json(await c.callTool({ name: 'find_tools', arguments: { query: 'dispatch fix', limit: 25 } }))
    const names = (out.tools as Array<{ name: string }>).map((t) => t.name)
    expect(names).not.toContain('dispatch_fix')
  })
})

describe('enable_toolset', () => {
  it('turns a group on, sends one tools/list_changed, and the new tools list and run', async () => {
    const { c, changes } = await connect({ projectId: APP_A })
    const before = (await c.listTools()).tools.map((t) => t.name)
    expect(before).not.toContain('run_qa_story')

    const out = json(await c.callTool({ name: 'enable_toolset', arguments: { toolset: 'qa' } }))
    await flush()
    expect(changes()).toBe(1)
    const enabled = out.enabled as string[]
    expect(enabled).toContain('run_qa_story')
    for (const name of enabled) expect(TOOL_FEATURE_MAP[name]).toBe('qa')

    const after = (await c.listTools()).tools.map((t) => t.name)
    expect(after).toEqual(expect.arrayContaining([...before, ...enabled]))
    expect(after.length).toBe(before.length + enabled.length)
  })

  it('is idempotent: a second call turns nothing on and sends no notification', async () => {
    const { c, changes } = await connect({ projectId: APP_A })
    await c.callTool({ name: 'enable_toolset', arguments: { toolset: 'qa' } })
    await flush()
    const again = json(await c.callTool({ name: 'enable_toolset', arguments: { toolset: 'qa' } }))
    await flush()
    expect(again.enabled).toEqual([])
    expect(changes()).toBe(1)
  })

  it('cannot turn on a tool the key scope removed', async () => {
    const { c } = await connect({ projectId: APP_A, scopes: ['mcp:read'] })
    json(await c.callTool({ name: 'enable_toolset', arguments: { toolset: 'all' } }))
    const names = (await c.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('dispatch_fix')
    expect(names).toContain('get_report_timeline')
  })

  it('rejects an unknown toolset', async () => {
    const { c } = await connect({ projectId: APP_A })
    const res = await c.callTool({ name: 'enable_toolset', arguments: { toolset: 'core' } })
    expect(res.isError).toBe(true)
  })
})

describe('one server for all projects', () => {
  const overview = {
    total: 2,
    defaultProjectId: null,
    projects: [
      { id: APP_A, name: 'Shop', repoUrls: ['https://github.com/acme/shop'] },
      { id: APP_B, name: 'Blog', repoUrls: ['git@github.com:acme/blog.git'] },
    ],
  }

  it("uses the project connected to this folder's git remote when the call names none", async () => {
    const calls: Call[] = []
    const { c } = await connect({
      fetch: stubFetch(calls, overview),
      gitRemoteUrl: async () => 'https://github.com/Acme/Blog.git',
    })
    ok(await c.callTool({ name: 'get_recent_reports', arguments: {} }))
    const reports = calls.find((x) => x.url.includes('/v1/admin/reports'))
    expect(reports?.projectHeader).toBe(APP_B)
  })

  it('takes `project` as a project name', async () => {
    const calls: Call[] = []
    const { c } = await connect({ fetch: stubFetch(calls, overview), gitRemoteUrl: async () => null })
    ok(await c.callTool({ name: 'get_recent_reports', arguments: { project: 'shop' } }))
    const reports = calls.find((x) => x.url.includes('/v1/admin/reports'))
    expect(reports?.projectHeader).toBe(APP_A)
  })

  it("falls back to the key's own project when the remote matches nothing", async () => {
    const calls: Call[] = []
    const { c } = await connect({
      fetch: stubFetch(calls, { ...overview, defaultProjectId: APP_A }),
      gitRemoteUrl: async () => 'https://github.com/acme/other',
    })
    ok(await c.callTool({ name: 'get_recent_reports', arguments: {} }))
    expect(calls.find((x) => x.url.includes('/v1/admin/reports'))?.projectHeader).toBe(APP_A)
  })

  it('asks for a project, listing both, when nothing decides it', async () => {
    const calls: Call[] = []
    const { c } = await connect({ fetch: stubFetch(calls, overview), gitRemoteUrl: async () => null })
    const res = await c.callTool({ name: 'get_recent_reports', arguments: {} })
    expect(res.isError).toBe(true)
    const text = (res.content as Array<{ text: string }>)[0]!.text
    expect(text).toContain('Shop')
    expect(text).toContain('Blog')
    expect(calls.some((x) => x.url.includes('/v1/admin/reports'))).toBe(false)
  })
})

describe('a tool that a description names but this connection does not have', () => {
  it('is answered with the toolset that turns it on, and works after that', async () => {
    const answer = { ok: true, data: { report_id: APP_B, timeline: [] } }
    const { c } = await connect({ projectId: APP_A, fetch: (async () => new Response(JSON.stringify(answer), { status: 200 })) as typeof fetch })
    const group = TOOL_FEATURE_MAP['get_report_timeline']!
    const call = () => c.callTool({ name: 'get_report_timeline', arguments: { reportId: APP_B } })
    await expect(call()).rejects.toThrow(`Call enable_toolset with "${group}", then call get_report_timeline again`)
    ok(await c.callTool({ name: 'enable_toolset', arguments: { toolset: group } }))
    ok(await call())
  })

  it('names the setting where nothing can be turned on from the chat', async () => {
    const { c } = await connect({ projectId: APP_A, features: ['vibe'] })
    const call = c.callTool({ name: 'dispatch_fix', arguments: {} })
    await expect(call).rejects.toThrow('add "fixes" to MUSHI_FEATURES')
    await expect(call).rejects.not.toThrow('enable_toolset')
  })

  it('does not blame the key when the setting is read-only', async () => {
    const { c } = await connect({ projectId: APP_A, features: ['chat'] })
    await expect(c.callTool({ name: 'transition_status', arguments: {} })).rejects.toThrow('this connection only reads (MUSHI_FEATURES)')
  })

  it('says which command makes a key that has it', async () => {
    const { c } = await connect({ projectId: APP_A, scopes: ['mcp:read'] })
    await expect(c.callTool({ name: 'dispatch_fix', arguments: {} })).rejects.toThrow('npx mushi-mushi login --upgrade-scope')
  })

  it('leaves a name nobody knows as it was', async () => {
    const { c } = await connect({ projectId: APP_A })
    await expect(c.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toThrow('no_such_tool not found')
  })
})
