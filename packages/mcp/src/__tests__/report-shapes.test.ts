/**
 * FILE: packages/mcp/src/__tests__/report-shapes.test.ts
 * PURPOSE: What the report tools hand an agent (report-shapes.ts, shared
 *          byte-for-byte with the hosted server).
 *   - get_report_detail returned the raw detail row, typed z.unknown(): every
 *     column including end_user_id, session_id and the joined end_users row.
 *     It now returns documented fields under a typed outputSchema, with
 *     includeRaw as the escape hatch (reporter identifiers removed either way).
 *   - get_report_evidence returned the reporter's session_id.
 *   - triage_issue returned z.unknown() fields and read the OLDEST fix attempt
 *     as "the last one" (the route orders newest first), and pointed
 *     get_fix_timeline at a report id.
 *   - merge_fix and generate_tdd_from_story declared output schemas without
 *     fields their routes return, so strict clients rejected a merge or a
 *     generated test PR that had already happened.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'
import {
  designExcerptFilesOf,
  designExcerptQueryOf,
  fixContextOf,
  projectReportDetail,
  recipeFromExcerpt,
  reportEvidenceOf,
  triageRecommendedActions, reportBesideFixContext } from '../report-shapes.js'

const API_ENDPOINT = 'https://api.test.mushimushi.dev'
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const REPORT_ID = '33333333-3333-4333-8333-333333333333'

/** A detail-route row as GET /v1/admin/reports/:id returns it (trimmed). */
const DETAIL_ROW = {
  id: REPORT_ID,
  project_id: PROJECT_ID,
  title: 'Pay button dead',
  summary: 'Checkout pay button does nothing',
  description: 'I click pay and nothing happens',
  status: 'fixing',
  category: 'bug',
  severity: 'high',
  component: 'Checkout',
  created_at: '2026-09-20T00:00:00Z',
  screenshot_url: 'https://cdn.example/s.png',
  console_logs: [{ level: 'error', message: 'TypeError' }],
  network_logs: [],
  stage2_analysis: { rootCause: 'handler unbound' },
  reproduction_steps: ['open checkout', 'click pay'],
  fix_attempts: [
    { id: 'fix-newest', status: 'running' },
    { id: 'fix-oldest', status: 'failed' },
  ],
  fix_packet: 'Paste this into your agent',
  inventory_action: { actionNodeId: 'node-1' },
  backend_spans: [{ id: 'span-1', trace_id: 't1', session_id: 'sess-in-span', span_json: {} }],
  // Internal columns, only with includeRaw.
  custom_metadata: { traceparent: '00-abc-def-01' },
  llm_invocations: [{ id: 'llm-1' }],
  screenshot_path: 'storage://supabase/bucket/key',
  // Reporter identity — never returned.
  end_user_id: 'eu-1',
  reporter_token_hash: 'hash-1',
  session_id: 'sess-1',
  reporter_display_name: 'Jane Doe',
  reporter_user_id: 'host-user-7',
  reporter_identity: { display_name: 'Jane Doe', external_user_id: 'host-user-7' },
  tester_id: 'tester-1',
}

function stubFetch(routes: Record<string, unknown>) {
  const urls: string[] = []
  const headers: Array<Record<string, string>> = []
  const stub = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    const h: Record<string, string> = {}
    for (const [k, v] of Object.entries((init?.headers as Record<string, string> | undefined) ?? {})) h[k.toLowerCase()] = v
    headers.push(h)
    const path = url.slice(API_ENDPOINT.length)
    const key = Object.keys(routes).find((k) => path === k || path.startsWith(`${k}?`))
    if (!key) return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: path } }), { status: 404 })
    return new Response(JSON.stringify({ ok: true, data: routes[key] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { stub, urls, headers }
}

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

/** projectId null = account mode (no MUSHI_PROJECT_ID). */
async function connect(stub: typeof fetch, projectId: string | null = PROJECT_ID): Promise<Client> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API_ENDPOINT,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    ...(projectId ? { projectId } : {}),
    fetch: stub,
    features: 'all',
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'report-shapes-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  // The client validates structuredContent against each tool's outputSchema
  // once it has listed the tools, so a shape mismatch fails the call.
  await c.listTools()
  client = c
  return c
}

/** Everything in DETAIL_ROW that identifies the reporter. */
const identityKeys = [
  'end_user_id',
  'reporter_token_hash',
  'session_id',
  'reporter_display_name',
  'reporter_user_id',
  'reporter_identity',
  'tester_id',
]

describe('projectReportDetail', () => {
  it('returns documented fields only, without reporter identifiers or span sessions', () => {
    const out = projectReportDetail(DETAIL_ROW, false)
    expect(out).toMatchObject({ id: REPORT_ID, summary: DETAIL_ROW.summary, fix_packet: 'Paste this into your agent' })
    for (const key of [...identityKeys, 'custom_metadata', 'llm_invocations', 'screenshot_path']) {
      expect(out, key).not.toHaveProperty(key)
    }
    expect(out.backend_spans).toEqual([{ id: 'span-1', trace_id: 't1', span_json: {} }])
  })

  it('includeRaw adds the internal columns but still drops reporter identifiers', () => {
    const out = projectReportDetail(DETAIL_ROW, true)
    expect(out).toHaveProperty('custom_metadata')
    expect(out).toHaveProperty('llm_invocations')
    for (const key of identityKeys) expect(out, key).not.toHaveProperty(key)
  })
})

describe('experience breakdown (ADR 0131)', () => {
  const experience = { version: 'ebt-v1', source: 'stage2', intent: 'pay for my order', layer_trace: [] }

  it('get_report_detail carries the codes, the experience and who wrote it', () => {
    const out = projectReportDetail(
      { ...DETAIL_ROW, eb_primary: 'ack', eb_secondary: null, experience, reporter_feeling: 'nothing_happened', reporter_kind: 'end_user' },
      false,
    )
    expect(out).toMatchObject({ eb_primary: 'ack', eb_secondary: null, experience, reporter_feeling: 'nothing_happened', reporter_kind: 'end_user' })
  })

  it('get_recent_reports sends the breakdown filter and returns the codes', async () => {
    const row = { id: REPORT_ID, status: 'new', summary: 'Pay does nothing', eb_primary: 'ack', eb_secondary: 'wait', reporter_feeling: null, experience, session_id: 'sess-1' }
    const { stub, urls } = stubFetch({ '/v1/admin/reports': { reports: [row], total: 1 } })
    const c = await connect(stub)
    const res = await c.callTool({ name: 'get_recent_reports', arguments: { breakdown: 'T' } })
    expect(urls[0]).toContain('breakdown=T')
    const out = res.structuredContent as { reports: Array<Record<string, unknown>> }
    expect(out.reports[0]).toEqual({ id: REPORT_ID, status: 'new', summary: 'Pay does nothing', eb_primary: 'ack', eb_secondary: 'wait', reporter_feeling: null })
  })

  // The api works out `breakdown` (what a person would read for the code, with the first-read
  // rule); stdio passes it through like the hosted MCP, and leaves the stored codes alone.
  const breakdown = {
    kind: 'first_read', words: 'Trust', family_only: true, family: 'T', species_code: 'ack',
    note: 'First read, not checked yet: only the kind of break is given until first reads agree with checked ones often enough.',
  }

  it("get_recent_reports passes the api's breakdown object through beside the stored codes", async () => {
    const row = { id: REPORT_ID, status: 'new', eb_primary: 'ack', eb_secondary: null, breakdown, experience: { source: 'stage1' } }
    const { stub } = stubFetch({ '/v1/admin/reports': { reports: [row], total: 1 } })
    const c = await connect(stub)
    const res = await c.callTool({ name: 'get_recent_reports', arguments: {} })
    const out = res.structuredContent as { reports: Array<Record<string, unknown>> }
    expect(out.reports[0]).toEqual({ id: REPORT_ID, status: 'new', eb_primary: 'ack', eb_secondary: null, breakdown })
  })

  it("get_report_detail and get_fix_context pass the api's breakdown object through", async () => {
    const detail = { ...DETAIL_ROW, eb_primary: 'ack', eb_secondary: null, breakdown }
    const { stub } = stubFetch({ [`/v1/admin/reports/${REPORT_ID}`]: detail })
    const c = await connect(stub)
    const res = await c.callTool({ name: 'get_report_detail', arguments: { reportId: REPORT_ID } })
    expect((res.structuredContent as { report: Record<string, unknown> }).report).toMatchObject({ eb_primary: 'ack', breakdown })
    const fix = await c.callTool({ name: 'get_fix_context', arguments: { reportId: REPORT_ID } })
    expect((fix.structuredContent as { report: Record<string, unknown> }).report).toMatchObject({ eb_primary: 'ack', breakdown })
  })

  it('get_recent_reports refuses a breakdown that is not a code or a family letter', async () => {
    const { stub, urls } = stubFetch({ '/v1/admin/reports': { reports: [], total: 0 } })
    const c = await connect(stub)
    const res = await c.callTool({ name: 'get_recent_reports', arguments: { breakdown: 'crash' } })
    expect(res.isError).toBe(true)
    expect(urls).toEqual([])
  })
})

describe('reportEvidenceOf', () => {
  it('carries the evidence but no session id', () => {
    const evidence = reportEvidenceOf(DETAIL_ROW, REPORT_ID)
    expect(evidence).toMatchObject({ report_id: REPORT_ID, console_logs: DETAIL_ROW.console_logs })
    expect(evidence).not.toHaveProperty('session_id')
    expect(JSON.stringify(evidence)).not.toContain('sess-')
  })
})

describe('triageRecommendedActions', () => {
  it('points at the newest fix attempt (the route orders newest first) by fixId', () => {
    const actions = triageRecommendedActions({ ...DETAIL_ROW, processing_error: null }, REPORT_ID)
    expect(actions[0]).toMatchObject({ tool: 'get_fix_timeline', args: { fixId: 'fix-newest' } })
  })

  it('treats a failed NEWEST attempt as blocked, and ignores an old failure', () => {
    const blocked = triageRecommendedActions(
      { ...DETAIL_ROW, status: 'classified', fix_attempts: [{ id: 'f2', status: 'failed' }, { id: 'f1', status: 'completed' }] },
      REPORT_ID,
    )
    expect(blocked.map((a) => a.action)).toEqual(['unblock_autofix', 'redispatch_after_unblock', 'check_blast_radius'])
    const recovered = triageRecommendedActions(
      { ...DETAIL_ROW, status: 'classified', fix_attempts: [{ id: 'f2', status: 'completed' }, { id: 'f1', status: 'failed' }] },
      REPORT_ID,
    )
    expect(recovered[0]).toMatchObject({ tool: 'dispatch_fix', args: { reportId: REPORT_ID } })
  })

  it('a report over the plan limit waits for its diagnosis: no fix is suggested', () => {
    const actions = triageRecommendedActions(
      { ...DETAIL_ROW, status: 'new', fix_attempts: [], processing_error: 'quota_exceeded:SPEND_CAP_REACHED' },
      REPORT_ID,
    )
    expect(actions[0]).toMatchObject({ action: 'wait_for_diagnosis', tool: 'get_usage' })
    expect(actions.map((a) => a.tool)).not.toContain('dispatch_fix')
  })

  it('suggests the blast radius of the inventory action for high severity', () => {
    const actions = triageRecommendedActions(DETAIL_ROW, REPORT_ID)
    expect(actions).toContainEqual(expect.objectContaining({ tool: 'get_blast_radius', args: { nodeId: 'node-1' } }))
  })
})

describe('report tools over MCP', () => {
  const routes = {
    [`/v1/admin/reports/${REPORT_ID}`]: DETAIL_ROW,
    [`/v1/admin/reports/${REPORT_ID}/timeline`]: { report_id: REPORT_ID, timeline: [] },
    '/v1/admin/reports/similarity': { results: [{ reportId: 'other', similarity: 0.8, description: 'd', category: 'bug', createdAt: null, reportGroupId: null }] },
    '/v1/admin/graph/blast-radius/node-1': { affected: [] },
    [`/v1/admin/mcp/logs/${PROJECT_ID}`]: { project_id: PROJECT_ID, entries: [] },
  }

  it('get_report_detail advertises a typed report and returns the projection', async () => {
    const c = await connect(stubFetch(routes).stub)
    const { tools } = await c.listTools()
    const out = tools.find((t) => t.name === 'get_report_detail')!.outputSchema!
    const report = (out.properties as Record<string, { properties?: Record<string, unknown> }>).report
    expect(Object.keys(report?.properties ?? {})).toEqual(expect.arrayContaining(['id', 'summary', 'status', 'severity', 'fix_attempts']))
    const res = await c.callTool({ name: 'get_report_detail', arguments: { reportId: REPORT_ID } })
    const got = (res.structuredContent as { report: Record<string, unknown> }).report
    expect(got.id).toBe(REPORT_ID)
    for (const key of identityKeys) expect(got, key).not.toHaveProperty(key)
    expect(got).not.toHaveProperty('custom_metadata')
    const raw = await c.callTool({ name: 'get_report_detail', arguments: { reportId: REPORT_ID, include_raw: true } })
    expect((raw.structuredContent as { report: Record<string, unknown> }).report).toHaveProperty('custom_metadata')
  })

  it('get_report_evidence drops the reporter session id', async () => {
    const c = await connect(stubFetch(routes).stub)
    const res = await c.callTool({ name: 'get_report_evidence', arguments: { reportId: REPORT_ID } })
    const text = (res.content as Array<{ text: string }>)[0]!.text
    expect(text).not.toContain('sess-1')
    expect(text).not.toContain('session_id')
  })

  describe('when the hourly limit of the similar-reports search is reached', () => {
    const limited = () => {
      const { stub } = stubFetch(routes)
      const asked: string[] = []
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input instanceof Request ? input.url : input)).pathname
        asked.push(path)
        if (!path.endsWith('/reports/similarity')) return stub(input as never, init as never)
        return new Response(JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED', message: 'You can search for similar reports 120 times an hour.' } }), { status: 429 })
      }) as typeof globalThis.fetch
      return { fetch, asked }
    }

    it('get_fix_context answers as always: it never searches', async () => {
      const { fetch, asked } = limited()
      const args = { name: 'get_fix_context', arguments: { reportId: REPORT_ID } }
      const res = await (await connect(fetch)).callTool(args)
      expect(res.isError).toBeFalsy()
      expect(res.structuredContent).toEqual((await (await connect(stubFetch(routes).stub)).callTool(args)).structuredContent)
      expect(asked.filter((p) => p.includes('similarity'))).toEqual([])
    })

    it('triage_issue answers with everything else and names the missing part', async () => {
      const args = { name: 'triage_issue', arguments: { reportId: REPORT_ID } }
      const got = async (f: typeof globalThis.fetch) => {
        const res = await (await connect(f)).callTool(args)
        expect(res.isError).toBeFalsy()
        return res.structuredContent as Record<string, unknown>
      }
      const { similar_bugs, partial_errors, ...rest } = await got(limited().fetch)
      expect(similar_bugs).toBeNull()
      expect(partial_errors).toEqual([expect.stringMatching(/^similarity: .*RATE_LIMITED.*120 times an hour/)])
      const { similar_bugs: _s, partial_errors: _p, ...all } = await got(stubFetch(routes).stub)
      expect(rest).toEqual(all)
    })

    it.each(['search_reports', 'get_similar_bugs'])('%s, which only searches, says why it has no answer', async (name) => {
      const res = await (await connect(limited().fetch)).callTool({ name, arguments: { query: 'pay' } })
      expect(res.isError).toBe(true)
      expect(JSON.stringify(res.content)).toContain('120 times an hour')
    })
  })

  it('triage_issue returns a packet that satisfies its typed outputSchema', async () => {
    const c = await connect(stubFetch(routes).stub)
    const res = await c.callTool({ name: 'triage_issue', arguments: { report_id: REPORT_ID } })
    expect(res.isError).toBeFalsy()
    const packet = res.structuredContent as Record<string, unknown>
    expect(packet.severity).toBe('high')
    expect(packet.partial_errors).toEqual([])
    expect((packet.similar_bugs as Array<{ reportId: string }>).map((s) => s.reportId)).toEqual(['other'])
    for (const key of identityKeys) expect(packet.report as Record<string, unknown>, key).not.toHaveProperty(key)
    const actions = packet.recommended_actions as Array<{ args?: Record<string, unknown> }>
    for (const a of actions) for (const k of Object.keys(a.args ?? {})) expect(k).not.toContain('_')
  })

  it('merge_fix accepts every field the merge route returns', async () => {
    const c = await connect(
      stubFetch({
        '/v1/admin/fixes/fix-1/merge': { merged: true, alreadyMerged: false, justMerged: true, reportId: REPORT_ID, reportStatus: 'fixed', sha: 'abc123' },
      }).stub,
    )
    const res = await c.callTool({ name: 'merge_fix', arguments: { fixId: 'fix-1' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ merged: true, justMerged: true, sha: 'abc123' })
  })

  it('generate_tdd_from_story accepts every field test-gen-from-story returns', async () => {
    const c = await connect(
      stubFetch({
        [`/v1/admin/inventory/${PROJECT_ID}/stories/story-1/generate-test`]: {
          qaStoryId: 'qa-1',
          prUrl: null,
          prReason: 'This app has no GitHub repo connected.',
          approvalStatus: 'pending_review',
          needsHumanReview: true,
          path: 'e2e/story-1.spec.ts',
          firecrawlActionsYaml: null,
        },
      }).stub,
    )
    const res = await c.callTool({ name: 'generate_tdd_from_story', arguments: { projectId: PROJECT_ID, storyNodeId: 'story-1' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ qaStoryId: 'qa-1', path: 'e2e/story-1.spec.ts' })
  })

  it('get_usage scopes by header (the route ignores ?project_id=) and returns structured content', async () => {
    const fetchLog = stubFetch({
      '/v1/admin/billing/stats': { projectId: PROJECT_ID, planId: 'hobby', diagnosesUsed: 3, reportsUsed: 12 },
    })
    // Account mode, so the header can only come from the argument.
    const c = await connect(fetchLog.stub, null)
    const res = await c.callTool({ name: 'get_usage', arguments: { project_id: PROJECT_ID } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ planId: 'hobby', diagnosesUsed: 3, reportsUsed: 12 })
    expect(fetchLog.urls.at(-1)).toBe(`${API_ENDPOINT}/v1/admin/billing/stats`)
    expect(fetchLog.headers.at(-1)?.['x-mushi-project-id']).toBe(PROJECT_ID)
  })
})

describe('design plane in get_fix_context (Plan 019)', () => {
  const EXCERPT = {
    state: 'drift',
    set: 'default',
    tokens: [{ path: 'color.action.primary', value: '#0055FF', cssVar: '--color-action-primary', ts: 'colorActionPrimary' }],
    findings: [{ file: 'src/Pay.tsx', line: 12, rule: 'off_token_color', value: '#0056ff', use: '--color-action-primary' }],
    score: 31,
    note: '1 open finding in the files you asked about.',
    truncated: false,
  }
  const withFiles = {
    ...DETAIL_ROW,
    fix_attempts: [
      { id: 'fix-newest', status: 'running', files_changed: ['src/Pay.tsx', 'src/a,b.tsx'] },
      { id: 'fix-oldest', status: 'failed', files_changed: ['src/Pay.tsx', 'src/Cart.tsx'] },
    ],
    fix_packet: '## Relevant code\n### `src/checkout/Button.tsx`\n```\nx\n```',
  }

  it('designExcerptFilesOf reads fix attempts first, then the fix packet, deduplicated', () => {
    expect(designExcerptFilesOf(withFiles)).toEqual(['src/Pay.tsx', 'src/Cart.tsx', 'src/checkout/Button.tsx'])
    expect(designExcerptFilesOf({ fix_attempts: null, fix_packet: null })).toEqual([])
  })

  it('recipeFromExcerpt never returns null and never passes through an unknown state', () => {
    expect(recipeFromExcerpt(EXCERPT)).toBe(EXCERPT)
    expect(recipeFromExcerpt({})).toMatchObject({ state: 'error' })
    expect(recipeFromExcerpt(null)).toMatchObject({ state: 'error' })
    expect(recipeFromExcerpt({ state: 'green', note: 'x' })).toMatchObject({ state: 'error' })
  })

  it('adds the design excerpt for the report files, inside the untrusted wrapper', async () => {
    const fetchLog = stubFetch({
      [`/v1/admin/reports/${REPORT_ID}`]: withFiles,
      [`/v1/admin/projects/${PROJECT_ID}/design/excerpt`]: EXCERPT,
    })
    const c = await connect(fetchLog.stub)
    const res = await c.callTool({ name: 'get_fix_context', arguments: { reportId: REPORT_ID } })
    expect(res.isError).toBeFalsy()
    expect((res.structuredContent as { recipe: unknown }).recipe).toEqual(EXCERPT)
    const excerptUrl = fetchLog.urls.find((u) => u.includes('/design/excerpt'))!
    expect(new URL(excerptUrl).searchParams.get('files')).toBe('src/Pay.tsx,src/Cart.tsx,src/checkout/Button.tsx')
    // The report id makes the excerpt carry the fixer context (schema, deploy, radar).
    expect(new URL(excerptUrl).searchParams.get('reportId')).toBe(REPORT_ID)
    expect((res.content as Array<{ text: string }>)[0]!.text.startsWith('<mushi-data role="')).toBe(true)
  })

  it('designExcerptQueryOf sends the files and the report id, and skips an id that is not a UUID', () => {
    const q = new URLSearchParams(designExcerptQueryOf(withFiles).slice(1))
    expect(q.get('files')).toBe('src/Pay.tsx,src/Cart.tsx,src/checkout/Button.tsx')
    expect(q.get('reportId')).toBe(REPORT_ID)
    expect(designExcerptQueryOf({ id: REPORT_ID })).toBe(`?reportId=${REPORT_ID}`)
    expect(designExcerptQueryOf({ id: '1 or 1=1', fix_attempts: null })).toBe('')
  })

  it('passes the fixer context through to recipe.context', async () => {
    const withContext = {
      ...EXCERPT,
      context: {
        schema: { state: 'ok', note: 'Tables the error names.', snapshotAt: '2026-10-01T00:00:00Z', tables: [{ name: 'orders', columns: ['id uuid'] }], missing: [] },
        deploy: { state: 'not_live', note: 'web still serves the commit it served before the fix merged.', lastFix: null, targets: [] },
        radar: { state: 'unknown', note: 'The hole checks have not run for this project yet.', checkedAt: null, findings: [] },
        truncated: false,
      },
    }
    const c = await connect(stubFetch({
      [`/v1/admin/reports/${REPORT_ID}`]: DETAIL_ROW,
      [`/v1/admin/projects/${PROJECT_ID}/design/excerpt`]: withContext,
    }).stub)
    const res = await c.callTool({ name: 'get_fix_context', arguments: { reportId: REPORT_ID } })
    const recipe = (res.structuredContent as { recipe: typeof withContext }).recipe
    expect(recipe.context.schema.tables[0].name).toBe('orders')
    expect(recipe.context.deploy.state).toBe('not_live')
  })

  it('still succeeds with recipe { state: error, note } when the excerpt read fails', async () => {
    const c = await connect(stubFetch({ [`/v1/admin/reports/${REPORT_ID}`]: DETAIL_ROW }).stub)
    const res = await c.callTool({ name: 'get_fix_context', arguments: { reportId: REPORT_ID } })
    expect(res.isError).toBeFalsy()
    const recipe = (res.structuredContent as { recipe: { state: string; note: string } }).recipe
    expect(recipe.state).toBe('error')
    expect(recipe.note).toMatch(/design excerpt/)
  })

  it('get_design_tokens forwards its filters and wraps the repo content', async () => {
    const fetchLog = stubFetch({
      [`/v1/admin/projects/${PROJECT_ID}/design/tokens`]: { projectId: PROJECT_ID, set: 'default', tokens: [], nameMap: {}, total: 0 },
    })
    const c = await connect(fetchLog.stub)
    const res = await c.callTool({ name: 'get_design_tokens', arguments: { group: 'color', type: 'color' } })
    expect(res.isError).toBeFalsy()
    expect(fetchLog.urls.at(-1)).toBe(`${API_ENDPOINT}/v1/admin/projects/${PROJECT_ID}/design/tokens?group=color&type=color`)
    expect((res.content as Array<{ text: string }>)[0]!.text.startsWith('<mushi-data role="get_design_tokens"')).toBe(true)
  })
})

describe('fixContextOf and the sample bug', () => {
  it('never hands an agent a fix prompt for the labelled sample bug', () => {
    const sample = fixContextOf({ fix_packet: 'Edit src/components/ProfileForm.tsx', custom_metadata: { source: 'mushi_sample' } })
    expect(sample.fixPrompt).toMatch(/sample bug, not a report from your app/)
    expect(sample.fixPrompt).not.toContain('ProfileForm')
    const real = fixContextOf({ fix_packet: 'Edit src/a.ts', custom_metadata: { source: 'widget' } })
    expect(real.fixPrompt).toBe('Edit src/a.ts')
  })
})

describe('the warnings about a report\'s own text', () => {
  const row = { id: 'r1', description: 'x', ai_addressed_text: { places: ['console'], hidden: false }, risky_command_text: { places: ['network'] }, agent_file_text: { places: ['description'] } }

  it('travel with the report, its evidence and the fix context', () => {
    const both = { ai_addressed_text: row.ai_addressed_text, risky_command_text: row.risky_command_text, agent_file_text: row.agent_file_text }
    expect(projectReportDetail(row, false)).toMatchObject(both)
    expect(reportEvidenceOf(row, 'r1')).toMatchObject(both)
    expect(fixContextOf(row)).toMatchObject({ aiAddressedText: both.ai_addressed_text, riskyCommandText: both.risky_command_text, agentFileText: both.agent_file_text })
  })

  it('are null, not missing, when nothing was found or an older server says nothing', () => {
    expect(fixContextOf({ id: 'r1' })).toMatchObject({ aiAddressedText: null, riskyCommandText: null, agentFileText: null })
    expect(reportEvidenceOf({ id: 'r1' }, 'r1')).toMatchObject({ ai_addressed_text: null, risky_command_text: null, agent_file_text: null })
  })
})

describe('the fix prompt goes out once', () => {
  const PROMPT = 'You are fixing a bug. Everything you need is below.'
  it('beside the fix context, the report no longer repeats the prompt', () => {
    const report = { id: 'r1', title: 'Pay does nothing', fix_packet: PROMPT }
    const sent = JSON.stringify({ report: reportBesideFixContext(report), ...fixContextOf(report) })
    expect(sent.split(PROMPT)).toHaveLength(2)
    expect(reportBesideFixContext(report)).toMatchObject({ id: 'r1', title: 'Pay does nothing' })
  })

  it("the sample bug's real-looking prompt does not travel with the note not to act on it", () => {
    const sample = { id: 's1', custom_metadata: { source: 'mushi_sample' }, fix_packet: PROMPT }
    const sent = JSON.stringify({ report: reportBesideFixContext(sample), ...fixContextOf(sample) })
    expect(sent).not.toContain(PROMPT)
    expect(sent).toContain('Do not change any code for it')
  })
})
