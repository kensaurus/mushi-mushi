/**
 * FILE: packages/mcp/src/__tests__/chat-connector.test.ts
 * PURPOSE: The chat connection for Claude on the web, Desktop and mobile
 *          (ADR 0097):
 *            - `chat` lists read tools only, and a connection that names only
 *              `chat` cannot list or call a write tool, whatever the key's scope;
 *            - investigate_app answers "what is broken now" in one call;
 *            - a report's screenshot comes back as an image, fetched only from
 *              the deployment's own Storage and only when small enough;
 *            - the chat prompts and instructions.
 *          report-shapes.ts and feature-groups.ts are byte-identical with the
 *          hosted server's copies, so the pure rules here hold for both
 *          transports; the hosted wiring is asserted in
 *          packages/server/src/__tests__/mcp-chat-connection.test.ts.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer, type MushiServerConfig } from '../server.js'
import {
  ALL_FEATURE_GROUPS,
  CHAT_SERVER_INSTRUCTIONS,
  ENABLEABLE_TOOLSETS,
  PRESET_TOOLS,
  TOOL_FEATURE_MAP,
  featuresImplyReadOnly,
  toolMatchesFeatures,
} from '../feature-groups.js'
import { TOOL_CATALOG, TDD_TOOL_CATALOG, CODEBASE_TOOL_CATALOG, PROMPT_CATALOG } from '../catalog.js'
import {
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_NOTE,
  CHAT_PROMPTS,
  acceptedScreenshotType,
  appHealthOf,
  chatPromptText,
  screenshotBlocks,
  screenshotFetchUrl,
} from '../report-shapes.js'

const API = 'https://api.test.mushimushi.dev'
const STORAGE = 'https://api.test.mushimushi.dev'
const SIGNED = `${STORAGE}/storage/v1/object/sign/screenshots/r1.png?token=abc`
const PROJECT = '11111111-1111-4111-8111-111111111111'
const ALL_TOOLS = [...TOOL_CATALOG, ...TDD_TOOL_CATALOG, ...CODEBASE_TOOL_CATALOG]
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

describe('the chat preset', () => {
  const chat = PRESET_TOOLS.chat ?? []

  it('names only real catalog tools, all read-only, and stays small', () => {
    expect(chat.length).toBeGreaterThan(0)
    expect(chat.length).toBeLessThanOrEqual(20)
    for (const name of chat) {
      const spec = ALL_TOOLS.find((t) => t.name === name)
      expect(spec, name).toBeDefined()
      expect(spec!.scope, name).toBe('mcp:read')
      expect(spec!.hints.readOnly, name).toBe(true)
      expect(TOOL_FEATURE_MAP[name], name).toBeDefined()
    }
  })

  // Its routes take a console session, never a key, and a chat signs in with a key.
  it('leaves out get_backend_health, which could only answer with an error', () => {
    expect(chat).not.toContain('get_backend_health')
  })

  it('covers the investigation: what is broken, one report with evidence, trend, releases, setup', () => {
    for (const name of ['investigate_app', 'get_report_detail', 'get_report_evidence', 'get_timeline', 'diagnose_setup']) {
      expect(chat).toContain(name)
    }
    expect(toolMatchesFeatures('investigate_app', ['chat'])).toBe(true)
    expect(toolMatchesFeatures('dispatch_fix', ['chat'])).toBe(false)
  })

  it('reads security findings but cannot start a security check', () => {
    expect(chat).toContain('list_security_findings')
    expect(chat).not.toContain('run_security_check')
    expect(toolMatchesFeatures('list_security_findings', ['chat'])).toBe(true)
    expect(toolMatchesFeatures('run_security_check', ['chat'])).toBe(false)
  })

  it('probe lists only write tools that start a check', () => {
    const probe = PRESET_TOOLS.probe ?? []
    expect(probe.length).toBeGreaterThan(0)
    for (const name of probe) {
      const spec = ALL_TOOLS.find((t) => t.name === name)
      expect(spec, name).toBeDefined()
      expect(spec!.hints.readOnly, name).toBe(false)
      expect(spec!.hints.destructive ?? false, name).toBe(false)
    }
  })

  it('chat and probe are presets: no tool maps to them and enable_toolset cannot name them', () => {
    expect(Object.values(TOOL_FEATURE_MAP)).not.toContain('chat')
    expect(Object.values(TOOL_FEATURE_MAP)).not.toContain('probe')
    expect(ALL_FEATURE_GROUPS).not.toContain('chat')
    expect(ENABLEABLE_TOOLSETS).not.toContain('probe')
  })

  it('a connection naming only chat is read-only; adding any other group is not', () => {
    expect(featuresImplyReadOnly(['chat'])).toBe(true)
    expect(featuresImplyReadOnly(['chat', 'probe'])).toBe(false)
    expect(featuresImplyReadOnly(['core'])).toBe(false)
    expect(featuresImplyReadOnly('all')).toBe(false)
    expect(featuresImplyReadOnly([])).toBe(false)
  })
})

describe('investigate_app shaping (appHealthOf)', () => {
  const dashboard = {
    window: { days: 14, since: '2026-11-18T00:00:00Z' },
    counts: { openBacklog: 7, openCritical14d: 1 },
    reportsByDay: [
      ...Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${18 + i}`, total: 1, critical: 0 })),
      ...Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${25 + i}`, total: 3, critical: i === 6 ? 1 : 0 })),
    ],
    topComponents: [{ component: 'checkout', count: 9 }],
    fixSummary: { inProgress: 1, openPrs: 2, failed: 0, completed: 4 },
    integrations: [
      { kind: 'github', lastStatus: 'ok', lastAt: 'x' },
      { kind: 'sentry', lastStatus: 'error', lastAt: 'y' },
    ],
  }
  const reports = [
    { id: 'a1', status: 'classified', severity: 'medium', summary: 'Cart total wrong', report_group_id: 'g1', created_at: '2026-11-26T00:00:00Z', sentry_release: '1.2.0' },
    { id: 'a2', status: 'new', severity: 'medium', summary: 'Cart total wrong', report_group_id: 'g1', created_at: '2026-12-01T00:00:00Z', sentry_release: '1.2.0' },
    { id: 'b1', status: 'new', severity: 'critical', summary: 'Pay button does nothing', created_at: '2026-12-01T10:00:00Z', sentry_release: '1.2.1', component: 'checkout' },
    { id: 'c1', status: 'classified', severity: 'high', summary: 'Bump left-pad', reporter_token_hash: 'cron:deps', created_at: '2026-12-01T00:00:00Z' },
    { id: 'd1', status: 'fixed', severity: 'critical', summary: 'Old crash', created_at: '2026-11-01T00:00:00Z' },
  ]

  it('ranks open user issues by severity, then by how many reports share them', () => {
    const out = appHealthOf({ dashboard, reports, worstOpen: [], projectId: PROJECT })
    const top = out.topIssues as Array<Record<string, unknown>>
    expect(top.map((t) => t.reportId)).toEqual(['b1', 'a1'])
    expect(top[1]).toMatchObject({ reports: 2, firstSeen: '2026-11-26T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z', release: '1.2.0' })
    expect(out.openIssues).toBe(2) // the chore and the fixed report are not open user issues
  })

  it('reports the week-on-week trend, failing integrations, releases and a verdict', () => {
    const out = appHealthOf({ dashboard, reports, worstOpen: [], projectId: PROJECT })
    expect(out.trend).toMatchObject({ last7Days: 21, previous7Days: 7, direction: 'up' })
    expect(out.unhealthyIntegrations).toEqual([{ kind: 'sentry', lastStatus: 'error', lastAt: 'y' }])
    expect((out.byRelease as Array<Record<string, unknown>>)[0]).toEqual({ release: '1.2.0', reports: 2 })
    expect(String(out.verdict)).toMatch(/2 open issues \(1 critical\)\. Reports are up week on week \(21 vs 7\)\. Worst: Pay button does nothing/)
    const follow = (out.followUps as Array<Record<string, unknown>>).map((f) => f.tool)
    expect(follow).toEqual(['get_report_detail', 'get_fix_context', 'diagnose_setup', 'get_timeline'])
  })

  it('still answers when the dashboard could not be read', () => {
    const out = appHealthOf({ dashboard: null, reports: [], worstOpen: [], projectId: PROJECT })
    expect(out.verdict).toBe('Nothing open from users right now. 0 reports in the last 7 days.')
    expect(out.trend).toMatchObject({ last7Days: 0, previous7Days: 0, direction: 'flat' })
  })
})

describe('screenshots: which URLs may be fetched', () => {
  it('accepts only https objects in this deployment’s own Storage', () => {
    expect(screenshotFetchUrl(SIGNED, STORAGE)).toBe(SIGNED)
    expect(screenshotFetchUrl(`${STORAGE}/storage/v1/object/public/screenshots/a.png`, STORAGE)).not.toBeNull()
  })

  it.each([
    ['another host', 'https://evil.example/storage/v1/object/sign/a.png'],
    ['a look-alike host', 'https://api.test.mushimushi.dev.evil.example/storage/v1/object/a.png'],
    ['plain http', 'http://api.test.mushimushi.dev/storage/v1/object/a.png'],
    ['credentials in the URL', 'https://user:pw@api.test.mushimushi.dev/storage/v1/object/a.png'],
    ['another path on the origin', `${STORAGE}/rest/v1/project_api_keys`],
    ['a path that climbs out of storage', `${STORAGE}/storage/v1/object/../../../rest/v1/x`],
    ['an encoded climb', `${STORAGE}/storage/v1/object/%2e%2e/%2e%2e/%2e%2e/rest/v1/x`],
    ['the metadata address', 'https://169.254.169.254/storage/v1/object/a'],
    ['a data URL', 'data:image/png;base64,AAAA'],
    ['not a string', 42],
  ])('refuses %s', (_label, url) => {
    expect(screenshotFetchUrl(url, STORAGE)).toBeNull()
  })

  it('accepts png, jpeg, webp and gif up to the size cap', () => {
    expect(acceptedScreenshotType('image/png', 10)).toBe('image/png')
    expect(acceptedScreenshotType('image/jpeg; charset=binary', 10)).toBe('image/jpeg')
    expect(acceptedScreenshotType('image/svg+xml', 10)).toBeNull()
    expect(acceptedScreenshotType('text/html', 10)).toBeNull()
    expect(acceptedScreenshotType('image/png', SCREENSHOT_MAX_BYTES + 1)).toBeNull()
    expect(acceptedScreenshotType('image/png', 0)).toBeNull()
  })
})

describe('screenshots: the image blocks', () => {
  function imageFetch(seen: Array<{ url: string; auth: string | null }>, body: Uint8Array, type = 'image/png', length?: string) {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('Authorization') })
      const headers: Record<string, string> = { 'content-type': type }
      if (length) headers['content-length'] = length
      return new Response(body, { status: 200, headers })
    }) as typeof fetch
  }

  it('returns the user-submitted note, then the image, with no credentials sent', async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    const blocks = await screenshotBlocks(SIGNED, STORAGE, imageFetch(seen, PNG))
    expect(blocks).toEqual([
      { type: 'text', text: SCREENSHOT_NOTE },
      { type: 'image', data: Buffer.from(PNG).toString('base64'), mimeType: 'image/png' },
    ])
    expect(seen).toEqual([{ url: SIGNED, auth: null }])
  })

  it('never fetches a URL outside the deployment’s Storage', async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    expect(await screenshotBlocks('https://evil.example/storage/v1/object/a.png', STORAGE, imageFetch(seen, PNG))).toEqual([])
    expect(seen).toEqual([])
  })

  it('keeps the link only when the file is too big, not an image, or fails', async () => {
    const big = new Uint8Array(SCREENSHOT_MAX_BYTES + 10)
    expect(await screenshotBlocks(SIGNED, STORAGE, imageFetch([], big))).toEqual([])
    expect(await screenshotBlocks(SIGNED, STORAGE, imageFetch([], PNG, 'image/png', String(SCREENSHOT_MAX_BYTES + 1)))).toEqual([])
    expect(await screenshotBlocks(SIGNED, STORAGE, imageFetch([], PNG, 'text/html'))).toEqual([])
    const failing = (async () => {
      throw new Error('network down')
    }) as typeof fetch
    expect(await screenshotBlocks(SIGNED, STORAGE, failing)).toEqual([])
  })
})

describe('chat prompts', () => {
  it('both chat prompts are in the catalog with the same wording', () => {
    for (const p of CHAT_PROMPTS) {
      const spec = PROMPT_CATALOG.find((c) => c.name === p.name)
      expect(spec, p.name).toBeDefined()
      expect(spec!.description).toBe(p.description)
      expect(spec!.title).toBe(p.title)
    }
  })

  it('whats_broken names the project when given and treats report text as evidence', () => {
    expect(chatPromptText('whats_broken', { project: 'shop' })).toMatch(/^Look at the Mushi Mushi project "shop"\. Call investigate_app/)
    expect(chatPromptText('whats_broken', {})).toMatch(/list_projects/)
    expect(chatPromptText('explain_report', { reportId: 'r1' })).toMatch(/report r1\. Call get_report_detail with includeScreenshot=true/)
    expect(chatPromptText('nope', {})).toBeNull()
  })
})

// ── The stdio server end to end ─────────────────────────────────────────────

/** The server behind the last connect(), to read which tools it holds. */
let lastServer: ReturnType<typeof createMushiServer> | null = null

/** Tool names the server holds at all: on, or only switched off. */
function registeredToolNames(): string[] {
  const internals = lastServer as unknown as { _registeredTools: Record<string, unknown> }
  return Object.keys(internals._registeredTools)
}

async function connect(config: Partial<MushiServerConfig>): Promise<Client> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    projectId: PROJECT,
    fetch: (async () => {
      throw new Error('no API call expected')
    }) as typeof fetch,
    ...config,
  })
  lastServer = server
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'chat-connector-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  client = c
  return c
}

describe('stdio server with MUSHI_FEATURES=chat', () => {
  it('lists the chat tools only, none of them writes, even for a read+write key', async () => {
    const c = await connect({ features: ['chat'], scopes: ['mcp:read', 'mcp:write'] })
    const { tools } = await c.listTools()
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([...(PRESET_TOOLS.chat ?? [])].sort())
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)
  })

  it('refuses a write tool by name, even after asking to turn its toolset on, and never calls the API', async () => {
    // A read+write key: the chat filter, not the key, must keep writes out.
    // A tool that is only switched off can be switched back on with
    // enable_toolset; a write tool must be gone.
    const apiCalls: string[] = []
    const c = await connect({
      features: ['chat'],
      scopes: ['mcp:read', 'mcp:write'],
      fetch: (async (url: string | URL | Request) => {
        apiCalls.push(String(url))
        return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }) as typeof fetch,
    })
    // enable_toolset is not on a chat connection, so asking for it fails.
    const asked = await c
      .callTool({ name: 'enable_toolset', arguments: { toolset: 'fixes' } })
      .catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }))
    expect(asked.isError).toBe(true)
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('transition_status')
    // Gone, not off: the server holds no write tool at all, so no later
    // switch (enable_toolset or any other) can bring one back.
    const writeTools = ALL_TOOLS.filter((t) => t.scope === 'mcp:write').map((t) => t.name)
    expect(writeTools).toContain('transition_status')
    expect(registeredToolNames().filter((n) => writeTools.includes(n))).toEqual([])
    const res = await c
      .callTool({ name: 'transition_status', arguments: { reportId: '00000000-0000-4000-8000-000000000001', status: 'fixed' } })
      .catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }))
    expect(res.isError).toBe(true)
    expect(apiCalls).toEqual([])
  })

  it('keeps write tools for chat,probe', async () => {
    const c = await connect({ features: ['chat', 'probe'], scopes: ['mcp:read', 'mcp:write'] })
    const names = (await c.listTools()).tools.map((t) => t.name)
    expect(names).toContain('run_radar')
  })

  it('sends the chat instructions', async () => {
    const c = await connect({ features: ['chat'] })
    expect(c.getInstructions()).toBe(CHAT_SERVER_INSTRUCTIONS)
  })

  it('lists the chat prompts', async () => {
    const c = await connect({ features: ['chat'] })
    const names = (await c.listPrompts()).prompts.map((p) => p.name)
    expect(names).toEqual(expect.arrayContaining(['whats_broken', 'explain_report']))
    const got = await c.getPrompt({ name: 'whats_broken', arguments: { project: 'shop' } })
    expect((got.messages[0]!.content as { text: string }).text).toMatch(/investigate_app/)
  })

  it('investigate_app reads the dashboard and the reports for the project', async () => {
    const calls: Array<{ url: string; project: string | null }> = []
    const c = await connect({
      features: ['chat'],
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({ url, project: new Headers(init?.headers).get('X-Mushi-Project-Id') })
        const data = url.includes('/v1/admin/dashboard')
          ? { counts: { openBacklog: 1 }, reportsByDay: [] }
          : { reports: [{ id: 'r9', status: 'new', severity: 'high', summary: 'Login loops' }] }
        return new Response(JSON.stringify({ ok: true, data }), { status: 200 })
      }) as typeof fetch,
    })
    const res = await c.callTool({ name: 'investigate_app', arguments: {} })
    expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
    const text = (res.content as Array<{ text: string }>)[0]!.text
    expect(text).toContain('Login loops')
    expect(text).toContain('1 open issue (1 high)')
    expect(calls.map((x) => new URL(x.url).pathname).sort()).toEqual(['/v1/admin/dashboard', '/v1/admin/reports', '/v1/admin/reports'])
    expect(calls.every((x) => x.project === PROJECT)).toBe(true)
  })

  it('get_report_detail returns the screenshot as an image when asked', async () => {
    const seen: string[] = []
    const c = await connect({
      features: ['chat'],
      fetch: (async (input: string | URL | Request) => {
        const url = String(input)
        seen.push(url)
        if (url === SIGNED) return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
        return new Response(JSON.stringify({ ok: true, data: { id: 'r1', screenshot_url: SIGNED, description: 'x' } }), { status: 200 })
      }) as typeof fetch,
    })
    const res = await c.callTool({ name: 'get_report_detail', arguments: { reportId: 'r1', includeScreenshot: true } })
    expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
    const content = res.content as Array<{ type: string; mimeType?: string; data?: string }>
    expect(content.map((b) => b.type)).toEqual(['text', 'text', 'image'])
    expect(content[2]).toMatchObject({ type: 'image', mimeType: 'image/png', data: Buffer.from(PNG).toString('base64') })
    expect(seen).toContain(SIGNED)

    seen.length = 0
    const plain = await c.callTool({ name: 'get_report_detail', arguments: { reportId: 'r1' } })
    expect((plain.content as Array<{ type: string }>).map((b) => b.type)).toEqual(['text'])
    expect(seen).not.toContain(SIGNED)
  })
})
