import { createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import * as entry from '../index.js'

const SECRET = 'jira-test-secret' // gitleaks:allow — made up for this test
const REPORT = '44444444-5555-4666-8777-888888888888'
const MUSHI = 'https://api.test/functions/v1/api'

interface Sent { method: string; path: string; body: Record<string, unknown> | undefined }

/** Jira knows one issue (BUG-7) as ours; Mushi answers like the api, so a path it does not have is a 404. */
function world(reportStatus = 'fixing', reopenedAt: string | null = null) {
  const sent: Sent[] = []
  const fetchImpl = vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = String(input)
    if (url.startsWith('https://api.atlassian.com/')) {
      return url.endsWith('/rest/api/3/issue/BUG-7/properties/mushi.reportId')
        ? Response.json({ key: 'mushi.reportId', value: { reportId: REPORT } })
        : new Response('{}', { status: 404 })
    }
    const call = { method: init.method ?? 'GET', path: url.slice(MUSHI.length), body: init.body ? JSON.parse(String(init.body)) : undefined }
    sent.push(call)
    if (refusalOf({ ...call, scopes: ['mcp:write'] })) return new Response('{}', { status: 404 })
    return Response.json({ ok: true, data: { id: REPORT, status: reportStatus, reopened_at: reopenedAt } })
  })
  return { sent, fetchImpl: fetchImpl as unknown as typeof fetch }
}

let server: Server | undefined
afterEach(() => {
  server?.close()
  server = undefined
  vi.restoreAllMocks()
})

async function deliver(w: ReturnType<typeof world>, payload: unknown, opts: { signature?: string; id?: string; times?: number; body?: string } = {}) {
  const receiver = entry.createJiraWebhookReceiver({
    secret: SECRET,
    apiEndpoint: MUSHI,
    apiKey: 'mushi_test',
    projectId: 'p-1',
    getTokens: () => ({ accessToken: 't', refreshToken: 'r', expiresAt: 0, cloudId: 'c-1', cloudUrl: 'https://acme.atlassian.net' }),
    fetchImpl: w.fetchImpl,
  })
  server = createServer((req, res) => void receiver(req, res))
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const body = opts.body ?? JSON.stringify(payload)
  const signature = opts.signature ?? `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`
  let status = 0
  for (let i = 0; i < (opts.times ?? 1); i++) {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
      method: 'POST',
      headers: { 'X-Hub-Signature': signature, 'X-Atlassian-Webhook-Identifier': opts.id ?? 'delivery-1' },
      body,
    })
    status = res.status
  }
  // The receiver answers Jira first and works after that.
  await new Promise((resolve) => setTimeout(resolve, 50))
  return status
}

const MOVED_AT = Date.parse('2026-12-20T10:00:00Z')
const moved = (name: string, category = 'done', resolution: string | null = null) => ({
  timestamp: MOVED_AT,
  webhookEvent: 'jira:issue_updated',
  issue: { key: 'BUG-7', fields: { status: { name, statusCategory: { key: category } }, resolution: resolution ? { name: resolution } : null } },
  changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: name }] },
})
const commented = (body: unknown, webhookEvent = 'comment_created') => ({
  webhookEvent,
  issue: { key: 'BUG-7' },
  comment: { id: '1', author: { displayName: 'Ana', emailAddress: 'ana@example.test' }, body },
})
const writes = (w: ReturnType<typeof world>) => w.sent.filter((s) => s.method !== 'GET')

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('createJiraWebhookReceiver', () => {
  it('closes the report as fixed when its issue is done, with the issue named in a team note', async () => {
    const w = world()
    expect(await deliver(w, moved('Done', 'done', 'Done'))).toBe(200)
    for (const call of w.sent) expect(refusalOf({ ...call, scopes: ['mcp:write'] })).toBeNull()
    expect(writes(w).map((s) => s.body)).toEqual([{ status: 'fixed', note: 'Jira issue BUG-7 moved to "Done".' }])
  })

  it.each(['Done', 'Resolved', 'FIXED'])('a done status that says so (%s) is enough when Jira sets no resolution', async (name) => {
    const w = world()
    await deliver(w, moved(name))
    expect(writes(w)[0]!.body).toMatchObject({ status: 'fixed' })
  })

  it('does not close a report again that was reopened after the move', async () => {
    const w = world('reopened', '2026-12-21T09:00:00+00:00')
    await deliver(w, moved('Done', 'done', 'Done'))
    expect(writes(w)).toEqual([])
  })

  it('closes a reopened report when its issue is done after that', async () => {
    const w = world('reopened', '2026-12-19T09:00:00+00:00')
    await deliver(w, moved('Done', 'done', 'Done'))
    expect(writes(w)[0]!.body).toMatchObject({ status: 'fixed' })
  })

  it.each(['fixed', 'verified', 'dismissed', 'resolved'])('leaves a report alone that is already %s', async (status) => {
    const w = world(status)
    await deliver(w, moved('Done'))
    expect(writes(w)).toEqual([])
  })

  it.each([["Won't Do", null], ['Done', 'Duplicate'], ['Cancelled', null], ['Closed', 'Cannot Reproduce'], ['Cancelled', 'Done'], ['Closed', null], ['Handed over', null]])(
    'done without saying it was fixed (%s, %s) is a note, never fixed',
    async (name, resolution) => {
      const w = world()
      await deliver(w, moved(name, 'done', resolution))
      expect(writes(w)).toHaveLength(1)
      expect(writes(w)[0]!.body).not.toHaveProperty('status')
      expect(writes(w)[0]!.body!.note).toContain('not closed here')
    },
  )

  it('ignores an edit of a done issue, a move that is not done, and an issue that is not ours', async () => {
    const w = world()
    await deliver(w, { ...moved('Done'), changelog: { items: [{ field: 'summary', toString: 'New' }] } })
    server!.close()
    await deliver(w, moved('In Review', 'indeterminate'))
    server!.close()
    await deliver(w, { ...moved('Done'), issue: { ...moved('Done').issue, key: 'BUG-8' } })
    expect(w.sent).toEqual([])
  })

  it('a new comment becomes a team note, without the author\'s address', async () => {
    const w = world()
    await deliver(w, commented('Seen on staging too.'))
    expect(writes(w).map((s) => s.body)).toEqual([{ note: 'Ana commented on BUG-7 in Jira:\n\nSeen on staging too.' }])
  })

  it('says so when it cuts a long comment', async () => {
    const w = world()
    await deliver(w, commented('x'.repeat(9000)))
    const note = String(writes(w)[0]!.body!.note)
    expect(note.length).toBeLessThanOrEqual(4000)
    expect(note).toMatch(/\[cut, the rest is on BUG-7 in Jira\]$/)
  })

  it('skips edited comments and the ones this plugin wrote to Jira itself', async () => {
    const w = world()
    await deliver(w, commented('Edited', 'comment_updated'))
    server!.close()
    await deliver(w, commented('Mushi fix applied: https://github.com/acme/app/pull/7'))
    expect(w.sent).toEqual([])
  })

  it('handles a repeated delivery once', async () => {
    const w = world()
    await deliver(w, commented('Once'), { times: 3 })
    expect(writes(w)).toHaveLength(1)
  })

  it('refuses a delivery without a body and says which Jira setting to change', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world()
    expect(await deliver(w, null, { body: '' })).toBe(400)
    expect(w.fetchImpl).not.toHaveBeenCalled()
    expect(error.mock.calls[0]!.join(' ')).toContain('Exclude body')
  })

  it.each(['sha1', 'sha512', null])('refuses a signature that is not marked sha256 (%s)', async (method) => {
    const w = world()
    const hex = createHmac('sha256', SECRET).update(JSON.stringify(moved('Done'))).digest('hex')
    expect(await deliver(w, moved('Done'), { signature: method ? `${method}=${hex}` : hex })).toBe(401)
    expect(w.fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a wrong signature', async () => {
    const w = world()
    expect(await deliver(w, moved('Done'), { signature: `sha256=${'0'.repeat(64)}` })).toBe(401)
    expect(w.fetchImpl).not.toHaveBeenCalled()
  })

  it('logs why a call failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world()
    w.fetchImpl = (async (url: unknown) =>
      String(url).includes('atlassian') ? Response.json({ value: { reportId: REPORT } }) : new Response('{}', { status: 403 })) as unknown as typeof fetch
    await deliver(w, moved('Done'))
    expect(error).toHaveBeenCalledWith('[mushi-plugin-jira] webhook processing error', 'HTTP 403')
  })
})
