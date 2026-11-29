// Webhook audit (2026-11-29): one `webhook_audit_open` call opens the pending
// row and answers the replay check, so a delivery costs two PostgREST calls
// (open + outcome patch) instead of three. Before migration 20261129050017
// the function is missing (PGRST202) and the middleware inserts + counts as
// before. A replay is still refused.
import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'

import { createWebhookMiddleware, ReplayAttackError } from '../../_shared/webhook-middleware.ts'

type Call = { kind: 'rpc' | 'from'; name: string; op?: string }

// deno-lint-ignore no-explicit-any
function fakeDb(rpcAnswer: { data: unknown; error: { code: string; message: string } | null }, priorCount = 0): { db: any; calls: Call[] } {
  const calls: Call[] = []
  const chain = (name: string) => {
    let op = 'select'
    // deno-lint-ignore no-explicit-any
    const b: any = {
      insert: () => ((op = 'insert'), b),
      update: () => ((op = 'update'), b),
      select: () => b,
      eq: () => b,
      in: () => b,
      gte: () => b,
      neq: () => b,
      single: () => {
        calls.push({ kind: 'from', name, op })
        return Promise.resolve({ data: { id: 'row-insert' }, error: null, status: 201 })
      },
      then: (resolve: (v: unknown) => void) => {
        calls.push({ kind: 'from', name, op })
        resolve({ data: null, count: priorCount, error: null })
      },
    }
    return b
  }
  const db = {
    rpc: (fn: string) => ({
      single: () => {
        calls.push({ kind: 'rpc', name: fn })
        return Promise.resolve({ ...rpcAnswer, status: rpcAnswer.error ? 404 : 200 })
      },
    }),
    from: (name: string) => chain(name),
  }
  return { db, calls }
}

// deno-lint-ignore no-explicit-any
const ctx: any = {
  req: {
    method: 'POST',
    url: 'https://x.supabase.co/functions/v1/webhooks-github-indexer',
    header: (h: string) => (h === 'CF-Connecting-IP' ? '203.0.113.9' : undefined),
  },
}

Deno.test('one call opens the row and answers the replay check', async () => {
  const { db, calls } = fakeDb({ data: { id: 'row-1', delivery_replayed: false }, error: null })
  const mw = createWebhookMiddleware('github', { db })
  const row = await mw.audit(ctx, '{"a":1}', 'delivery-1')
  assertEquals(row.id, 'row-1')
  await mw.checkReplay(row.id, 'delivery-1')
  assertEquals(calls, [{ kind: 'rpc', name: 'webhook_audit_open' }])
})

Deno.test('a delivery already accepted is still refused', async () => {
  const { db } = fakeDb({ data: { id: 'row-2', delivery_replayed: true }, error: null })
  const mw = createWebhookMiddleware('github', { db })
  const row = await mw.audit(ctx, '{}', 'delivery-2')
  await assertRejects(() => mw.checkReplay(row.id, 'delivery-2'), ReplayAttackError)
})

Deno.test('a replay check for another delivery id still counts', async () => {
  const { db, calls } = fakeDb({ data: { id: 'row-3', delivery_replayed: false }, error: null }, 1)
  const mw = createWebhookMiddleware('slack', { db })
  const row = await mw.audit(ctx, '{}', 'delivery-3')
  await assertRejects(() => mw.checkReplay(row.id, 'trigger-9'), ReplayAttackError)
  assert(calls.some((c) => c.kind === 'from' && c.name === 'webhook_audit_log' && c.op === 'select'))
})

Deno.test('without the function (PGRST202) it inserts and counts as before', async () => {
  const { db, calls } = fakeDb({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
  const mw = createWebhookMiddleware('github', { db })
  const row = await mw.audit(ctx, '{}', 'delivery-4')
  assertEquals(row.id, 'row-insert')
  await mw.checkReplay(row.id, 'delivery-4')
  assertEquals(calls.map((c) => `${c.kind}:${c.name}:${c.op ?? ''}`), [
    'rpc:webhook_audit_open:',
    'from:webhook_audit_log:insert',
    'from:webhook_audit_log:select',
  ])
})
