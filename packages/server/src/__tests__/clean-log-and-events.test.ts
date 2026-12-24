/** A failed send: its error text holds the address, and the address is the key. Neither the log line nor the event says it. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

type Event = Record<string, any>
const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('npm:@sentry/deno@^9', () => sdk)

const KEY = 'a1b2c3d4'.repeat(4)
const PROJECT = '/v1/admin/projects/0b7c1b7e-1111-4222-8333-444455556666'
const failed = () => new TypeError(`error sending request for url (https://discord.com/api/webhooks/123/${KEY}): client error (Connect)`)

let beforeSend: (event: Event) => Event | null
let lines: string[]
beforeAll(async () => {
  vi.stubEnv('MUSHI_LOG_FORMAT', 'json')
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SENTRY_DSN_SERVER' ? 'https://a@o1.ingest.sentry.io/1' : undefined) } })
  const { ensureSentry } = await import('../../supabase/functions/_shared/sentry.ts')
  ensureSentry('api')
  beforeSend = sdk.init.mock.calls[0][0].beforeSend
})
beforeEach(() => {
  lines = []
  for (const kind of ['log', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((line) => { lines.push(String(line)) })
  sdk.captureMessage.mockClear()
})
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('a log line keeps what failed, where and for whom', async () => {
  const { log } = await import('../../supabase/functions/_shared/logger.ts')
  const err = failed()
  log.error(`Discord: ${err.message}`, { err, text: String(err), nested: { list: [err.message] }, note: `asked ${PROJECT}` })

  expect(lines).toHaveLength(1)
  expect(lines[0]).not.toContain(KEY)
  expect(JSON.parse(lines[0]!)).toMatchObject({
    msg: 'Discord: error sending request for url (https://discord.com/…): client error (Connect)',
    err: { name: 'TypeError' },
    note: `asked ${PROJECT}`,
  })
  // The event gets the same.
  expect(JSON.stringify(sdk.captureMessage.mock.calls)).not.toContain(KEY)
})

it('an event keeps its texts readable without the key', () => {
  const text = failed().message
  const event = beforeSend({
    message: text,
    logentry: { message: text, params: [text] },
    exception: { values: [{ type: 'TypeError', value: text }, { type: 'Error', value: 'send failed' }] },
    extra: { cause: text, deep: { list: [{ text }] }, n: 1 },
    tags: { path: PROJECT, note: text },
    request: { method: 'POST', url: `https://shop.example.com/x?token=${KEY}`, query_string: `token=${KEY}`, data: 'typed words', headers: { 'x-api-key': KEY } },
  })!
  expect(JSON.stringify(event)).not.toMatch(new RegExp(`${KEY}|typed words`))
  expect(event.exception.values.map((v: Event) => v.value)).toEqual(['error sending request for url (https://discord.com/…): client error (Connect)', 'send failed'])
  expect(event.tags.path).toBe(PROJECT)
  expect(event.extra.n).toBe(1)
  expect(event.request.method).toBe('POST')
})

it('an event says no value of a field named after a key, in its data and its headers', () => {
  const event = beforeSend({
    extra: { password: 'three short words', deep: { headers: { 'x-api-key': 'abc123', cookie: 'a=b' } }, hasToken: true, keyId: 'k1' },
    request: { method: 'GET', headers: { Authorization: 'one two', 'x-mushi-user-token': 'abc123', accept: 'text/html' } },
  })!
  expect(event.extra).toEqual({ password: '[redacted]', deep: { headers: { 'x-api-key': '[redacted]', cookie: '[redacted]' } }, hasToken: true, keyId: 'k1' })
  expect(event.request.headers).toEqual({ Authorization: '[redacted]', 'x-mushi-user-token': '[redacted]', accept: 'text/html' })
})

it('an event is named and grouped by its route, without the long parts of the path', () => {
  const grouped = (fingerprint: string[]) => beforeSend({ fingerprint, transaction: `GET ${fingerprint.at(-1)}` })!
  const shared = grouped(['db-error', '42703', `/api/v1/invitations/${KEY}/accept`])
  expect(shared.fingerprint).toEqual(['db-error', '42703', '/api/v1/invitations/<id>/accept'])
  expect(shared.transaction).toBe('GET /api/v1/invitations/<id>/accept')
  // Unchanged, so the issues that exist keep their events.
  for (const same of [['{{ default }}', 'x'], ['db-error', 'unknown', '/api/v1/admin/projects/:id/reports/:n']]) {
    expect(grouped(same).fingerprint).toEqual(same)
  }
})

it('an event that cannot be cleaned is not sent', () => {
  const event = { get message(): string { throw new Error('unreadable') } }
  expect(beforeSend(event)).toBeNull()
})
