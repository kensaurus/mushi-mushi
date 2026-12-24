import { beforeAll, describe, expect, it } from 'vitest'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import { createMushiClient, MushiPluginApiError } from '../client.js'

const REPORT = '44444444-5555-4666-8777-888888888888'
const BASE = 'https://api.test/functions/v1/api'

interface Sent { method: string; path: string; headers: Record<string, string>; body: unknown }

/** Answers like the api: 404 for a route it does not have, 403 for a key it does not take. */
function client(scopes: string[]) {
  const sent: Sent[] = []
  const mushi = createMushiClient({
    apiKey: 'mushi_test',
    projectId: 'p-1',
    baseUrl: `${BASE}/`,
    fetchImpl: (async (url: string, init: RequestInit) => {
      const call = {
        method: init.method ?? 'GET',
        path: url.slice(BASE.length),
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      }
      sent.push(call)
      const refusal = refusalOf({ ...call, scopes })
      if (refusal) return new Response(JSON.stringify({ ok: false, error: { message: refusal } }), { status: refusal.includes('no such route') ? 404 : 403 })
      return new Response(JSON.stringify({ ok: true, data: { id: REPORT } }), { status: 200 })
    }) as unknown as typeof fetch,
  })
  return { mushi, sent }
}

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('createMushiClient', () => {
  it('reads a report with a key that may read', async () => {
    const { mushi, sent } = client(['mcp:read'])
    await expect(mushi.fetchReport(REPORT)).resolves.toEqual({ ok: true, data: { id: REPORT } })
    expect(sent[0]).toMatchObject({ method: 'GET', headers: { 'X-Mushi-Api-Key': 'mushi_test', 'X-Mushi-Project': 'p-1' } })
  })

  it('a comment is a team note unless the reporter should see it', async () => {
    const { mushi, sent } = client(['mcp:write'])
    await mushi.comment(REPORT, 'Paged on-call.')
    await mushi.comment(REPORT, 'Paged on-call.', { visibleToReporter: false })
    await mushi.comment(REPORT, 'We are on it.', { visibleToReporter: true })
    expect(sent.map((s) => s.body)).toEqual([{ note: 'Paged on-call.' }, { note: 'Paged on-call.' }, { message: 'We are on it.' }])
    expect(sent[2]!.path).toBe(`/v1/sync/reports/${REPORT}/reply`)
  })

  it('sets a status, with the reason as a team note', async () => {
    const { mushi, sent } = client(['mcp:write'])
    await mushi.setStatus(REPORT, 'fixed', 'Closed in our tracker')
    await mushi.setStatus(REPORT, 'dismissed')
    expect(sent.map((s) => s.body)).toEqual([{ status: 'fixed', note: 'Closed in our tracker' }, { status: 'dismissed' }])
  })

  it('a refused call throws with the status and the answer', async () => {
    const { mushi } = client(['report:write'])
    const err = await mushi.setStatus(REPORT, 'fixed').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MushiPluginApiError)
    expect((err as MushiPluginApiError).status).toBe(403)
  })
})
