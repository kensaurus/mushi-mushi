/**
 * FILE: history-loss.test.ts
 * PURPOSE: The Billing page says how many reports a smaller plan would delete, by the
 *          same exceptions the nightly sweep makes, and never a made-up number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { historyLoss } from '../../supabase/functions/_shared/retention-policy.ts'

const at = new Date('2027-01-31T00:00:00Z')
let policies: Array<{ project_id: string; reports_retention_days: number | null; legal_hold: boolean }>
let asked: { apps: string[]; from: string; before: string } | null
let broken: string | null

const db = {
  from: (table: string) => {
    const error = broken === table ? { message: 'down' } : null
    let apps: string[] = []
    let from = ''
    const q = {
      select: () => q,
      in: (_c: string, ids: string[]) => {
        apps = ids
        return table === 'reports' ? q : Promise.resolve({ data: error ? null : policies, error })
      },
      gte: (_c: string, since: string) => {
        from = since
        return q
      },
      lt: async (_c: string, before: string) => {
        asked = { apps, from, before }
        return { count: error ? null : 7, error }
      },
    }
    return q
  },
} as unknown as Parameters<typeof historyLoss>[0]

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-20T00:00:00Z') })
  policies = []
  asked = null
  broken = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe('historyLoss', () => {
  it('counts what the smaller plan deletes on that day, without what the current plan deletes by then anyway', async () => {
    expect(await historyLoss(db, ['a', 'b'], 90, 30, at)).toEqual({ keeps_days: 30, reports: 7 })
    expect(asked).toEqual({ apps: ['a', 'b'], from: '2026-11-02T00:00:00.000Z', before: '2027-01-01T00:00:00.000Z' })
  })

  it('an annual plan that ends in months: no number, because those reports are still to come', async () => {
    expect(await historyLoss(db, ['a'], 90, 30, new Date('2027-10-01T00:00:00Z'))).toEqual({ keeps_days: 30, reports: null })
    expect(asked).toBeNull()
  })

  it('leaves out an app on legal hold and one with its own saved window', async () => {
    policies = [
      { project_id: 'a', reports_retention_days: null, legal_hold: true },
      { project_id: 'b', reports_retention_days: 365, legal_hold: false },
    ]
    await historyLoss(db, ['a', 'b', 'c'], 90, 30, at)
    expect(asked!.apps).toEqual(['c'])
    expect(await historyLoss(db, ['a', 'b'], 90, 30, at)).toEqual({ keeps_days: 30, reports: 0 })
  })

  it('says "not known", never 0, when a read fails', async () => {
    for (const table of ['project_retention_policies', 'reports']) {
      broken = table
      expect(await historyLoss(db, ['a'], 90, 30, at)).toEqual({ keeps_days: 30, reports: null })
    }
  })
})
