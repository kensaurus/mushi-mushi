/**
 * FILE: packages/mcp/src/__tests__/next-step-followable.test.ts
 * PURPOSE: An agent told "fix the worst bug of this app" follows the tool each
 *          answer names. On the default tool set that used to end in "Tool
 *          triage_issue disabled": triage_next_steps named a tool that is off
 *          by default, and use_mushi never named get_fix_context (2027-01-01).
 *          Every step is called here exactly as it is returned.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ALL_SCOPES, MUSHI_SERVER_INSTRUCTIONS, type McpScope } from '../catalog.js'
import type { FeatureFilter } from '../feature-groups.js'
import { createMushiServer } from '../server.js'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const id = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  status: 'classified',
  severity: 'medium',
  category: 'bug',
  summary: `Bug ${n}`,
  created_at: '2026-12-01T00:00:00Z',
  ...over,
})
type Row = ReturnType<typeof row>
interface Step { tool: string; reason: string; action: string; args: { reportId?: string } }

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

async function connect(newest: Row[], worstOpen: Row[] = [], features: FeatureFilter = ['core'], scopes: readonly McpScope[] = ALL_SCOPES, projectId: string | null = PROJECT_ID) {
  const sent: Array<{ path: string; body: unknown }> = []
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: 'https://api.test.mushimushi.dev',
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    projectId: projectId ?? undefined,
    features,
    scopes,
    fetch: (async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input))
      sent.push({ path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : null })
      const one = [...newest, ...worstOpen].find((r) => url.pathname.endsWith(`/reports/${r.id}`))
      const data = url.pathname.endsWith('/v1/admin/reports')
        ? { reports: url.searchParams.get('status') === 'open' ? worstOpen : newest, total: 1 }
        : (one ?? {})
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch,
  })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'next-step-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(st), client.connect(ct)])
  return { c: client, sent }
}

const steps = async (c: Client): Promise<Step[]> => {
  const res = await c.callTool({ name: 'triage_next_steps', arguments: {} })
  expect(res.isError).toBeFalsy()
  return (res.structuredContent as { steps: Step[] }).steps
}

describe('the default tools lead from "fix the worst bug" to the fix context', () => {
  it('reaches get_fix_context in two calls', async () => {
    const { c } = await connect([row(1), row(2, { severity: 'critical' })])
    const [first] = await steps(c)
    expect(first).toMatchObject({ tool: 'get_fix_context', args: { reportId: id(2) } })
    const res = await c.callTool({ name: first!.tool, arguments: first!.args })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toHaveProperty('fixPrompt')
  })

  it('every kind of step names a tool that is on, and says how to turn on the better one', async () => {
    const { c } = await connect([
      row(1, { processing_error: 'autofix_blocked: no repo' }),
      row(2, { last_reporter_reply_at: '2026-12-02T00:00:00Z' }),
      row(3, { status: 'fixing' }),
      row(4, { status: 'fixing' }),
      row(5, { severity: 'high' }),
    ])
    const all = await steps(c)
    expect(all).toHaveLength(5)
    for (const step of all) {
      // diagnose_setup needs the preflight answer, which this stub does not have; it is on by default.
      if (step.tool === 'diagnose_setup') continue
      const res = await c.callTool({ name: step.tool, arguments: step.args })
      expect(res.isError, `${step.tool}: ${JSON.stringify(res.content).slice(0, 200)}`).toBeFalsy()
    }
    const waiting = all.find((s) => s.action.startsWith('Answer'))!
    expect(waiting.tool).toBe('get_report_detail')
    expect(waiting.reason).toContain('get_report_timeline is off on this connection. Call enable_toolset with "triage" to turn it on.')
    expect(waiting.reason).toContain('reply_to_reporter is off on this connection. Call enable_toolset with')
  })

  it('says a write tool needs another key when this one only reads', async () => {
    const { c } = await connect([row(2, { last_reporter_reply_at: '2026-12-02T00:00:00Z' })], [], ['core'], ['mcp:read'])
    const [waiting] = await steps(c)
    expect(waiting!.reason).toContain('reply_to_reporter needs a key with mcp:write.')
  })

  it('names the full tools when they are on', async () => {
    const { c } = await connect([row(2, { last_reporter_reply_at: '2026-12-02T00:00:00Z' })], [], 'all')
    const [waiting] = await steps(c)
    expect(waiting!.tool).toBe('get_report_timeline')
    expect(waiting!.reason).not.toContain('enable_toolset')
  })

  it('never leaves the worst open bug out, however many steps come first', async () => {
    const { c } = await connect([
      row(1, { processing_error: 'autofix_blocked: no repo' }),
      row(2, { last_reporter_reply_at: '2026-12-02T00:00:00Z', status: 'fixed' }),
      row(3, { status: 'fixing' }),
      row(4, { status: 'fixing' }),
      row(5, { severity: 'low' }),
      row(6, { severity: 'critical' }),
    ])
    const all = await steps(c)
    expect(all.map((s) => s.args?.reportId)).toEqual([undefined, id(2), id(3), id(4), id(6)])
  })

  it('a closed bug is never "blocked", and an open one whose automatic fix was refused is still listed', async () => {
    const refused = { processing_error: 'autofix_blocked: no repo' }
    const { c } = await connect([row(1, { ...refused, status: 'fixed' }), row(2, { ...refused, status: 'dismissed' })])
    expect(await steps(c)).toEqual([])
    const { c: open } = await connect([row(1, { ...refused, status: 'fixed' }), row(3, { ...refused, severity: 'high' })])
    const all = await steps(open)
    expect(all.map((s) => s.action)).toEqual(['Unblock auto-fix (1 report blocked)', expect.stringContaining('Fix [high]')])
    expect(all[1]!.args.reportId).toBe(id(3))
  })

  it('finds a serious open bug older than the newest reports, and a reopened one', async () => {
    const { c } = await connect(
      [row(1, { status: 'fixed' }), row(2, { severity: 'low' })],
      [row(3, { status: 'reopened', severity: 'critical' }), row(4, { status: 'grouped', severity: 'high' }), row(2, { severity: 'low' })],
    )
    expect((await steps(c)).map((s) => s.args.reportId)).toEqual([id(3), id(4), id(2)])
  })

  it('on an account connection a step keeps the project the caller named, and can be called as it is', async () => {
    const { c } = await connect([row(1)], [], ['core'], ALL_SCOPES, null)
    const res = await c.callTool({ name: 'triage_next_steps', arguments: { projectId: PROJECT_ID } })
    const [first] = (res.structuredContent as { steps: Step[] }).steps
    expect(first!.args).toEqual({ reportId: id(1), projectId: PROJECT_ID })
    expect((await c.callTool({ name: first!.tool, arguments: first!.args })).isError).toBeFalsy()
  })

  it('serious bugs behind a page of maintenance chores come first, as on Home', async () => {
    const chore = (n: number) => row(n, { reporter_token_hash: 'cron:sec', source: 'security_advisory' })
    const { c } = await connect(
      Array.from({ length: 100 }, (_, i) => chore(i + 10)),
      [row(1, { severity: 'high' }), row(2, { severity: 'high', status: 'triaged' }), chore(10)],
    )
    const all = await steps(c)
    expect(all.slice(0, 2).map((s) => [s.tool, s.args.reportId])).toEqual([['get_fix_context', id(1)], ['get_fix_context', id(2)]])
  })

  it('a security finding put off until later is not a chore yet', async () => {
    const put = row(1, { reporter_token_hash: 'cron:sec', security_later_until: '2999-01-01' })
    expect(await steps((await connect([put])).c)).toEqual([])
  })

  it('use_mushi sends the same intent down the same path', async () => {
    const { c } = await connect([row(1)])
    const res = (await c.callTool({ name: 'use_mushi', arguments: { intent: 'fix the worst bug of this app' } })) as { content: Array<{ text: string }> }
    const text = res.content[0]!.text
    expect(text).toContain('Call `triage_next_steps` to get started.')
    expect(text).toContain('Then call get_fix_context with that reportId')
  })

  it('the server instructions start with tools that are on by default', async () => {
    const { c } = await connect([])
    const on = new Set((await c.listTools()).tools.map((t) => t.name))
    const toFixABug = MUSHI_SERVER_INSTRUCTIONS.slice(MUSHI_SERVER_INSTRUCTIONS.indexOf('To fix a bug'), MUSHI_SERVER_INSTRUCTIONS.indexOf('Report text'))
    const named = toFixABug.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []
    expect(named).toContain('get_fix_context')
    expect(named.filter((n) => !on.has(n))).toEqual([])
  })
})

describe('transition_status', () => {
  it('sends the severity, the area and what fixed it, and says an agent did it', async () => {
    const { c, sent } = await connect([row(1)])
    const res = await c.callTool({
      name: 'transition_status',
      arguments: { reportId: id(1), status: 'fixed', severity: 'high', component: 'checkout', fixedHow: 'PR 12' },
    })
    expect(res.isError).toBeFalsy()
    expect(sent.at(-1)!.body).toEqual({ status: 'fixed', severity: 'high', component: 'checkout', fixed_how: 'PR 12', via: 'agent' })
  })
})
