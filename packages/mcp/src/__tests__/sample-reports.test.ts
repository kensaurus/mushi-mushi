/**
 * FILE: packages/mcp/src/__tests__/sample-reports.test.ts
 * PURPOSE: The report list leaves out the sample, test and seed reports a
 *          project starts with. get_recent_reports and triage_next_steps say
 *          how many they left out, and when the app has no real report yet
 *          get_recent_reports returns the samples marked `sample: true`, as
 *          the console's Bugs list does, while triage_next_steps never turns
 *          a sample into work.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer, pinnedProjectRefusal } from '../server.js'
import { projectReportListRow, reportListResult } from '../report-shapes.js'

const API_ENDPOINT = 'https://api.test.mushimushi.dev'
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const SAMPLE_ID = '44444444-4444-4444-8444-444444444444'

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

async function connect(list: unknown): Promise<{ c: Client; urls: string[] }> {
  const urls: string[] = []
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API_ENDPOINT,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    projectId: PROJECT_ID,
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      urls.push(url)
      if (!new URL(url).pathname.endsWith('/v1/admin/reports')) throw new Error(`unexpected call: ${url}`)
      return new Response(JSON.stringify({ ok: true, data: list }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch,
    features: 'all',
  })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'sample-reports-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(st), c.connect(ct)])
  client = c
  return { c, urls }
}

const sampleRow = { id: SAMPLE_ID, status: 'classified', severity: 'high', category: 'bug', summary: 'Sample: the Pay button does nothing', created_at: '2026-12-01T00:00:00Z' }
const realRow = { ...sampleRow, id: '55555555-5555-4555-8555-555555555555', summary: 'Pay does nothing on Safari' }

describe('get_recent_reports and sample reports', () => {
  it('says how many sample reports the list left out, and asks for the counts', async () => {
    const { c, urls } = await connect({ reports: [realRow], total: 1, facets: { hiddenTest: 2 }, testFallback: false })
    const res = await c.callTool({ name: 'get_recent_reports', arguments: {} })
    expect(res.isError).toBeFalsy()
    expect(new URL(urls[0]!).searchParams.get('facets')).toBe('1')
    const out = res.structuredContent as { reports: Array<Record<string, unknown>>; hidden: { sample: number | null }; samplesShown: boolean }
    expect(out.hidden).toEqual({ sample: 2 })
    expect(out.samplesShown).toBe(false)
    expect(out.reports[0]).not.toHaveProperty('sample')
  })

  it('shows the samples, each marked, when the app has no real report yet', async () => {
    const { c } = await connect({ reports: [sampleRow], total: 1, facets: { hiddenTest: 1 }, testFallback: true })
    const res = await c.callTool({ name: 'get_recent_reports', arguments: {} })
    const out = res.structuredContent as { reports: Array<Record<string, unknown>>; hidden: { sample: number | null }; samplesShown: boolean }
    expect(out.samplesShown).toBe(true)
    expect(out.hidden).toEqual({ sample: 0 })
    expect(out.reports).toHaveLength(1)
    expect(out.reports[0]).toMatchObject({ id: SAMPLE_ID, sample: true })
  })

  it('projects each row as the list does, and marks only the samples', () => {
    const shown = reportListResult({ reports: [sampleRow], total: 1, testFallback: true }, false)
    expect(shown.reports[0]).toEqual({ ...projectReportListRow(sampleRow, false), sample: true })
  })

  it('says it does not know the count when the server sends no facets', () => {
    expect(reportListResult({ reports: [], total: 0 }, false)).toEqual({ reports: [], total: 0, hidden: { sample: null }, samplesShown: false })
  })
})

describe('triage_next_steps and sample reports', () => {
  it('never turns a sample into a step, and says only samples exist', async () => {
    const { c } = await connect({ reports: [sampleRow], total: 1, facets: { hiddenTest: 1 }, testFallback: true })
    const res = await c.callTool({ name: 'triage_next_steps', arguments: {} })
    expect(res.isError).toBeFalsy()
    const out = res.structuredContent as { steps: unknown[]; summary: string; hidden: { sample: number | null } }
    expect(out.steps).toEqual([])
    expect(out.summary).toMatch(/^No real report yet: only sample reports/)
  })

  it('counts the samples it left out beside real work', async () => {
    const { c } = await connect({ reports: [realRow], total: 1, facets: { hiddenTest: 3 }, testFallback: false })
    const res = await c.callTool({ name: 'triage_next_steps', arguments: {} })
    const out = res.structuredContent as { steps: unknown[]; summary: string; hidden: { sample: number | null } }
    expect(out.hidden).toEqual({ sample: 3 })
    expect(out.summary).toContain('(3 sample reports left out.)')
  })
})

describe('a server pinned by MUSHI_PROJECT_ID', () => {
  it('refuses a call naming another project before the tool runs, and allows its own', async () => {
    const other = '99999999-9999-4999-8999-999999999999'
    const { c, urls } = await connect({ reports: [], total: 0, facets: { hiddenTest: 0 }, testFallback: false })
    // get_inventory used to send another projectId straight to the API (it does not resolve projectId itself).
    const refused = await c.callTool({ name: 'get_inventory', arguments: { projectId: other } })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toMatch(/pinned to project .*MUSHI_PROJECT_ID, or the project the CLI saved/)
    expect(urls).toEqual([])
    const own = await c.callTool({ name: 'get_recent_reports', arguments: { projectId: PROJECT_ID } })
    expect(own.isError).toBeFalsy()
    expect(urls).toHaveLength(1)
  })

  it('pinnedProjectRefusal allows no projectId, the pinned one in any case, and anything when unpinned', () => {
    expect(pinnedProjectRefusal({}, PROJECT_ID)).toBeNull()
    expect(pinnedProjectRefusal({ projectId: PROJECT_ID.toUpperCase() }, PROJECT_ID)).toBeNull()
    expect(pinnedProjectRefusal({ projectId: 'other' }, undefined)).toBeNull()
    expect(pinnedProjectRefusal({ projectId: 'other' }, PROJECT_ID)).toMatch(/Leave projectId out/)
  })
})
