/**
 * FILE: sec1214-cursor-webhook-replay.test.ts
 * PURPOSE: The Cursor v0 webhook's signed body must carry a `timestamp` inside
 *          the replay window. X-Webhook-ID dedupe remembers only the last 25
 *          ids per attempt, so before 2026-12-14 a captured, correctly signed
 *          delivery could be replayed at any later time.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { createFakeDb, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  apply: vi.fn(async (): Promise<{ applied: boolean; reason?: string }> => ({ applied: true })),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('test must inject deps.db')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  withSentry: (_name: string, handler: unknown) => handler,
}))
vi.mock('../../supabase/functions/_shared/agent-adapters.ts', () => ({
  applyCloudAgentOutcome: (...args: unknown[]) => mocks.apply(...(args as [])),
}))

import { handleCursorWebhook } from '../../supabase/functions/cursor-webhook/index.ts'

const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const AGENT_ID = 'bc-11111111-2222-5333-8444-555555555555'
const SECRET = 'f'.repeat(64)
const secretFor = async () => SECRET
const NOW = Date.parse('2026-12-14T12:00:00Z')
const now = () => NOW

function signed(payload: Record<string, unknown>): Request {
  const body = JSON.stringify(payload)
  const hex = createHmac('sha256', SECRET).update(body).digest('hex')
  return new Request(`https://x.supabase.co/functions/v1/cursor-webhook?project=${PROJECT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': `sha256=${hex}`, 'X-Webhook-ID': 'wh-1' },
    body,
  })
}

function db() {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select') {
      return { data: { id: 'fa-1', project_id: PROJECT, report_id: 'r', agent: 'cursor_cloud', status: 'running', pr_url: null, cursor_agent_id: AGENT_ID, external_agent_ref: {} } }
    }
    return { data: null }
  }).db
}

const finished = (timestamp?: string) => ({
  event: 'statusChange',
  ...(timestamp ? { timestamp } : {}),
  id: AGENT_ID,
  status: 'FINISHED',
  target: { prUrl: 'https://github.com/o/r/pull/12' },
})

beforeEach(() => mocks.apply.mockClear())

describe('cursor-webhook replay window', () => {
  it('applies a delivery dated now', async () => {
    const res = await handleCursorWebhook(signed(finished('2026-12-14T11:59:30Z')), { db: db(), secretFor, now })
    expect(await res.json()).toMatchObject({ ok: true, applied: true })
    expect(mocks.apply).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no timestamp', undefined],
    ['a day old', '2026-12-13T12:00:00Z'],
    ['an hour and a minute old', '2026-12-14T10:59:00Z'],
    ['ten minutes in the future', '2026-12-14T12:10:00Z'],
    ['an unparseable date', 'yesterday'],
  ])('ignores a signed delivery with %s and applies nothing', async (_label, ts) => {
    const res = await handleCursorWebhook(signed(finished(ts)), { db: db(), secretFor, now })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, ignored: 'stale_timestamp' })
    expect(mocks.apply).not.toHaveBeenCalled()
  })
})
