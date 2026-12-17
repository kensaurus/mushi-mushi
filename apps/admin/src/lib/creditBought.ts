/**
 * FILE: apps/admin/src/lib/creditBought.ts
 * PURPOSE: "What the credit bought" on Spend credits (owner's request, 2026-12-17): the server's
 *          per-account counts (GET /v1/admin/byok/credit-bought, _shared/credit-bought.ts) and their
 *          words. A Cursor account has two meters ("pools"); they are never added. A run's measured
 *          share is an upper bound, so it is said as "at most".
 */

export const CREDIT_BOUGHT_PATH = '/v1/admin/byok/credit-bought'

type Role = 'write' | 'review' | 'plan'

export interface PoolSpend {
  meter: number | null
  byRole: Record<Role, number>
  measured: number
  unclaimed: number | null
  perShipped: number | null
  runs: { measured: number; notMeasured: number }
  untrusted: number
  notMeasured: boolean
}

export interface AccountBought {
  keyId: string
  label: string | null
  period: { from: string; to: string } | null
  pools: Record<'first' | 'other', PoolSpend> | null
  runs: Record<Role, { routed: number; measured: number; endUnknown: number; tooLow: number }>
  funnel: { attempts: number; noPr: number; written: number; approved: number; shipped: number; confirmed: number }
  stuck: { approvedNotMerged: number; waitingForOwner: number; closedUnmerged: number }
}

export interface CreditBoughtData {
  accounts: AccountBought[]
  notRouted: { attempts: number; prs: number }
}

export const POOL_NAME = { first: 'First-party models', other: 'Other models' } as const
export const ROLE_NAME: Readonly<Record<Role, string>> = { write: 'Writing fixes', review: 'Reviewing fixes', plan: 'Planning' }

/** "0.4 points", one decimal, for a share of a pool's plan. */
export function points(n: number): string {
  return `${n.toFixed(1)} ${n === 1 ? 'point' : 'points'}`
}

/** "Measured for 54 of 95 planning runs": only the roles with a run, the ones with gaps first. */
export function measuredWords(runs: AccountBought['runs']): string | null {
  const parts = (Object.keys(ROLE_NAME) as Role[])
    .filter((r) => runs[r].routed > 0)
    .sort((a, b) => runs[a].measured / runs[a].routed - runs[b].measured / runs[b].routed)
    .map((r) => `${runs[r].measured} of ${runs[r].routed} ${ROLE_NAME[r].toLowerCase()} runs`)
  const marked = (Object.keys(ROLE_NAME) as Role[]).reduce((n, r) => n + runs[r].endUnknown + runs[r].tooLow, 0)
  if (marked > 0) parts.push(`${marked} marked unreliable`)
  return parts.length ? `Measured: ${parts.join(', ')}` : null
}

/** "Dec 21": the day the account's meter resets. */
export function resetWords(to: string): string {
  return new Date(to).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
