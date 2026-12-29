/**
 * claimIngestBudget: one 503 from the gateway in front of the database is not a spent budget
 * (Sentry MUSHI-MUSHI-SERVER-4Z). It asks once more, and still fails closed when that fails too.
 */
import { describe, expect, it, vi } from 'vitest'
import { claimIngestBudget } from '../../supabase/functions/api/routes/ingest-budget.ts'

type RpcError = { message: string; code?: string } | null
const GATEWAY: RpcError = { message: 'Service temporarily unavailable.' }
const statusOf = (error: RpcError) => (!error ? 204 : error === GATEWAY ? 503 : error.code === 'P0001' ? 400 : 500)

async function claim(answers: RpcError[]) {
  const rpc = vi.fn(async () => {
    const error = answers.shift() ?? null
    return { error, status: statusOf(error) }
  })
  const failedClosed = vi.fn()
  const budget = { scope: 'product_events', perProjectPerMinute: 10, perIpPerMinute: 5 }
  const outcome = await claimIngestBudget({ rpc } as never, 'project', null, budget, failedClosed)
  return { outcome, calls: rpc.mock.calls.length, reports: failedClosed.mock.calls.length }
}

describe('claimIngestBudget', () => {
  it('asks once more when the database never answered', async () => {
    expect(await claim([GATEWAY, null])).toEqual({ outcome: 'ok', calls: 2, reports: 0 })
  })

  it('still fails closed, and says so, when the second try fails too', async () => {
    expect(await claim([GATEWAY, GATEWAY])).toEqual({ outcome: 'limited', calls: 2, reports: 1 })
  })

  it('sees a budget that is spent on the second try', async () => {
    expect(await claim([GATEWAY, { message: 'rate_limit_exceeded', code: 'P0001' }])).toEqual({ outcome: 'limited', calls: 2, reports: 0 })
  })

  it('never asks again after an answer from the database', async () => {
    expect(await claim([{ message: 'rate_limit_exceeded', code: 'P0001' }])).toEqual({ outcome: 'limited', calls: 1, reports: 0 })
    expect(await claim([{ message: 'canceling statement due to statement timeout', code: '57014' }])).toEqual({ outcome: 'limited', calls: 1, reports: 1 })
  })
})
