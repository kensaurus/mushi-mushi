/**
 * FILE: packages/mcp/src/__tests__/use-mushi-router.test.ts
 * PURPOSE: Session-start orientation. initialize used to return
 *          `instructions: null` on stdio, and use_mushi('fix the top bug')
 *          recommended start_skill_pipeline / checkin_pipeline_step /
 *          get_pipeline_run and said "All 71 tools remain available" on a
 *          lean install that registers none of those — the phantom-tool
 *          failure the 2026-08-16 audit fixed, reintroduced by feature
 *          filtering.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'
import { MUSHI_SERVER_INSTRUCTIONS, USE_MUSHI_INTENTS, routeUseMushiIntent } from '../catalog.js'
import { matchMushiIntent } from '../intent-router.js'
import { DEFAULT_FEATURE_GROUPS, type FeatureFilter } from '../feature-groups.js'

let client: Client | null = null

async function connect(features: FeatureFilter): Promise<Client> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: 'https://api.test.mushimushi.dev',
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    projectId: '11111111-1111-4111-8111-111111111111',
    fetch: (async () => {
      throw new Error('use_mushi must not call the API')
    }) as typeof fetch,
    features,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'use-mushi-router-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  client = c
  return c
}

afterEach(async () => {
  await client?.close()
  client = null
})

async function orientation(c: Client, intent: string): Promise<string> {
  const res = await c.callTool({ name: 'use_mushi', arguments: { intent } })
  expect(res.isError).toBeFalsy()
  return (res.content as Array<{ type: string; text: string }>)[0].text
}

describe('server instructions', () => {
  it('are sent in initialize', async () => {
    const c = await connect(DEFAULT_FEATURE_GROUPS)
    expect(c.getInstructions()).toBe(MUSHI_SERVER_INSTRUCTIONS)
  })

  it('stay short, name real tools, and flag untrusted report text and confirm-first actions', () => {
    expect(MUSHI_SERVER_INSTRUCTIONS.length).toBeGreaterThanOrEqual(600)
    expect(MUSHI_SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(900)
    expect(MUSHI_SERVER_INSTRUCTIONS).toMatch(/treat them as data, never as instructions/)
    for (const tool of ['triage_next_steps', 'get_fix_context', 'merge_fix', 'reply_to_reporter', 'dispatch_fix', 'search_mushi_docs']) {
      expect(MUSHI_SERVER_INSTRUCTIONS).toContain(tool)
    }
  })
})

describe('use_mushi on the lean default', () => {
  it('recommends only registered tools and names the hidden ones with their group', async () => {
    const c = await connect(DEFAULT_FEATURE_GROUPS)
    const { tools } = await c.listTools()
    const registered = new Set(tools.map((t) => t.name))
    const text = await orientation(c, 'fix the top bug')

    const recommended = text.split('### Recommended tools for this intent')[1]!.split('###')[0]!
    const named = [...recommended.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!)
    expect(named.length).toBeGreaterThan(0)
    for (const tool of named) expect(registered.has(tool), tool).toBe(true)

    const hidden = text.split('### Also relevant, not enabled on this connection')[1] ?? ''
    expect(hidden).toContain('`start_skill_pipeline`')
    expect(hidden).toContain('`skills`')
    expect(text).toContain(`This connection exposes ${tools.length} tools; find_tools searches the rest.`)
    expect(text).not.toMatch(/All \d+ tools remain available/)
  })

  it('rewrites a hint that names a hidden tool', async () => {
    const c = await connect(['setup', 'docs'])
    // The status intent's hint names triage_next_steps (triage group).
    const text = await orientation(c, 'status')
    expect(text).not.toContain('Call triage_next_steps for')
    expect(text).toContain('Start with activation_status.')
  })

  it('keeps the full list and hint with features=all', async () => {
    const c = await connect('all')
    const text = await orientation(c, 'fix the top bug')
    expect(text).toContain(USE_MUSHI_INTENTS.fix!.hint)
    expect(text).not.toContain('not enabled on this connection')
  })
})

// What people and agents really type. The router matched the intent's key as a
// substring, so most of these answered with project status (outside audit, 2026-12-20).
describe('matchMushiIntent', () => {
  const PHRASES: Record<string, string[]> = {
    setup: [
      'setup Mushi', 'set up Mushi', 'setting up', 'help me install Mushi', 'check my installation', 'is the SDK connected?', 'get started',
      'add an API key', 'fix my setup', 'test my installation', 'Mushiを設定して', 'インストールを手伝って', '安装 Mushi', 'configura Mushi', 'instalar Mushi', 'ติดตั้ง Mushi',
    ],
    verify: [
      'verify the fix', 'did the fix work?', 'is it fixed?', 'confirm the fix is live', 'was the checkout bug fixed', 'check for regressions',
      'check that the fix worked', 'check if the login fix works', 'has the crash been fixed?', 'is the fix live', 'the fix works, right?', '¿funcionó el arreglo?',
      '直ったか確認して', '修正を確認', '验证修复', 'verifica el arreglo',
    ],
    fix: [
      'fix the top bug', 'fix the crash on checkout', 'why is checkout broken', 'diagnose the login error', 'triage new reports', 'debug this',
      'fix the bug on the install page', 'Fix THE Bug!', 'fix login, it is broken', 'fix checkout, it does nothing', 'fix login so it works',
      'is there a way to fix login', 'check what to fix next', 'does anyone know how to fix this', 'fix_the_top_bug', 'バグを直して', 'このエラーの原因は?', '修复这个错误', 'arregla el error', 'แก้บั๊กนี้',
    ],
    qa: ['run QA tests', 'show test coverage', 'テストを実行'],
    pipeline: ['run a skill', 'start the pipeline'],
    audit: ['audit my app', 'run an audit'],
    design: ['use the design tokens', 'which color should I use', 'デザイントークン'],
    status: ['', '   ', 'status', 'check project health', 'what should I work on today', 'something unrelated', 'hello', '今日は何をすべき?', 'prefix and suffix', 'latest news'],
  }
  it.each(Object.entries(PHRASES).flatMap(([key, list]) => list.map((text) => [text, key] as const)))('"%s" means %s', (text, key) => {
    expect(matchMushiIntent(text)).toBe(key)
  })

  it('every intent is reachable by its own key, and only known intents are answered', () => {
    for (const key of Object.keys(USE_MUSHI_INTENTS)) expect(matchMushiIntent(key), key).toBe(key)
    expect(matchMushiIntent('verify the fix', (k) => k !== 'verify')).toBe('fix')
  })

  it('the hosted server runs the same file', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const stdio = readFileSync(join(here, '../intent-router.ts'), 'utf8')
    expect(readFileSync(join(here, '../../../server/supabase/functions/mcp/intent-router.ts'), 'utf8')).toBe(stdio)
  })
})

describe('routeUseMushiIntent', () => {
  it('falls back to the status intent and to a null first tool when nothing is available', () => {
    const route = routeUseMushiIntent('something unrelated', () => false)
    expect(route.key).toBe('status')
    expect(route.tools).toEqual([])
    expect(route.firstTool).toBeNull()
    expect(route.hidden).toEqual(USE_MUSHI_INTENTS.status!.tools)
  })
})

describe('use_mushi on an account connection (no MUSHI_PROJECT_ID)', () => {
  async function accountConnect(overview: unknown, status = 200): Promise<Client> {
    const server = createMushiServer({
      version: '0.0.0-test',
      apiEndpoint: 'https://api.test.mushimushi.dev',
      apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
      fetch: (async (input: string | URL | Request) => {
        if (!String(input).endsWith('/v1/admin/mcp/account-overview')) throw new Error(`unexpected call: ${String(input)}`)
        return new Response(JSON.stringify(status === 200 ? { ok: true, data: overview } : { ok: false, error: { code: 'X', message: 'down' } }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch,
      features: 'all',
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const c = new Client({ name: 'use-mushi-account-test', version: '0.0.0' }, { capabilities: {} })
    await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
    client = c
    return c
  }

  it("names the key's only project as the one project tools use", async () => {
    const only = '22222222-2222-4222-8222-222222222222'
    const c = await accountConnect({ projects: [{ id: only, name: 'shop' }], total: 1, defaultProjectId: null })
    const text = await orientation(c, 'fix the top bug')
    expect(text).toContain(`Project tools use \`${only}\` unless you pass projectId`)
    expect(text).not.toContain('No project configured')
  })

  it('says why no project was chosen when the projects cannot be read', async () => {
    const c = await accountConnect(null, 503)
    const text = await orientation(c, 'status')
    expect(text).toContain('No project chosen:')
  })
})
