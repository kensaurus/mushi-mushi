/**
 * FILE: history-loss.test.ts
 * PURPOSE: The Billing page says how many reports a smaller plan would delete, by the
 *          same exceptions the nightly sweep makes, and never a made-up number.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { historyLoss } from '../../supabase/functions/_shared/retention-policy.ts'

const at = new Date('2027-01-31T00:00:00Z')
let policies: Array<{ project_id: string; reports_retention_days: number | null; legal_hold: boolean }>
let asked: { apps: string[]; before: string } | null
let broken: string | null

const db = {
  from: (table: string) => {
    const error = broken === table ? { message: 'down' } : null
    let apps: string[] = []
    const q = {
      select: () => q,
      in: (_c: string, ids: string[]) => {
        apps = ids
        return table === 'reports' ? q : Promise.resolve({ data: error ? null : policies, error })
      },
      lt: async (_c: string, before: string) => {
        asked = { apps, before }
        return { count: error ? null : 7, error }
      },
    }
    return q
  },
} as unknown as Parameters<typeof historyLoss>[0]

beforeEach(() => {
  policies = []
  asked = null
  broken = null
})

describe('historyLoss', () => {
  it('counts the reports older than the new window on the day it starts', async () => {
    expect(await historyLoss(db, ['a', 'b'], 30, at)).toEqual({ keeps_days: 30, reports: 7 })
    expect(asked).toEqual({ apps: ['a', 'b'], before: '2027-01-01T00:00:00.000Z' })
  })

  it('leaves out an app on legal hold and one with its own saved window', async () => {
    policies = [
      { project_id: 'a', reports_retention_days: null, legal_hold: true },
      { project_id: 'b', reports_retention_days: 365, legal_hold: false },
    ]
    await historyLoss(db, ['a', 'b', 'c'], 30, at)
    expect(asked!.apps).toEqual(['c'])
    expect(await historyLoss(db, ['a', 'b'], 30, at)).toEqual({ keeps_days: 30, reports: 0 })
  })

  it('says "not known", never 0, when a read fails', async () => {
    for (const table of ['project_retention_policies', 'reports']) {
      broken = table
      expect(await historyLoss(db, ['a'], 30, at)).toEqual({ keeps_days: 30, reports: null })
    }
  })
})
