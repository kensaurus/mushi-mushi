/**
 * A report read by id when the project the call resolved to is not the
 * report's (2026-12-06: get_report_detail said "Report not found" for a real
 * report in another of the key's projects). The api answers
 * REPORT_IN_OTHER_PROJECT with that project's id, only when the key can open
 * it; the server asks once more with it. An entry bound by MUSHI_PROJECT_ID
 * keeps its binding and shows the api's message.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'

const API_ENDPOINT = 'https://api.test.mushimushi.dev'
const ASKED = '11111111-1111-4111-8111-111111111111'
const OTHER = '55555555-5555-4555-8555-555555555555'
const REPORT_ID = '22222222-2222-4222-8222-222222222222'

interface Call { path: string; project: string | null }

function reportApi() {
  const calls: Call[] = []
  const stub = (async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const project = new Headers(init?.headers).get('X-Mushi-Project-Id')
    calls.push({ path, project })
    const body =
      path === `/v1/admin/reports/${REPORT_ID}` && project === OTHER
        ? { ok: true, data: { id: REPORT_ID, project_id: OTHER, summary: 'Totals off by one', fix_attempts: [] } }
        : path === `/v1/admin/reports/${REPORT_ID}`
          ? { ok: false, error: { code: 'REPORT_IN_OTHER_PROJECT', message: `This report is in another of your projects (${OTHER}).`, projectId: OTHER } }
          : { ok: false, error: { code: 'NOT_FOUND', message: `no route ${path}` } }
    return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { stub, calls }
}

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

async function connect(stub: typeof fetch, projectId?: string): Promise<Client> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API_ENDPOINT,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    ...(projectId ? { projectId } : {}),
    fetch: stub,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'report-read-other-project-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  client = c
  return c
}

const text = (res: unknown) => ((res as { content: Array<{ type: string; text?: string }> }).content.find((b) => b.type === 'text')?.text ?? '')

describe('reading a report that is in another of the key\'s projects', () => {
  it('get_report_detail asks once more with the project the api named', async () => {
    const { stub, calls } = reportApi()
    const c = await connect(stub)
    const res = await c.callTool({ name: 'get_report_detail', arguments: { reportId: REPORT_ID, projectId: ASKED } })
    expect((res as { isError?: boolean }).isError).not.toBe(true)
    expect(text(res)).toContain('Totals off by one')
    expect(calls.filter((x) => x.path === `/v1/admin/reports/${REPORT_ID}`).map((x) => x.project)).toEqual([ASKED, OTHER])
  })

  it('an entry bound by MUSHI_PROJECT_ID keeps its binding and shows the api message', async () => {
    const { stub, calls } = reportApi()
    const c = await connect(stub, ASKED)
    const res = await c.callTool({ name: 'get_report_detail', arguments: { reportId: REPORT_ID } })
    expect((res as { isError?: boolean }).isError).toBe(true)
    expect(text(res)).toContain('REPORT_IN_OTHER_PROJECT')
    expect(calls.filter((x) => x.path === `/v1/admin/reports/${REPORT_ID}`)).toHaveLength(1)
  })
})
