/**
 * FILE: packages/server/supabase/functions/_shared/signup-to-a1-load.ts
 * PURPOSE: The operator's median minutes from sign-up to A1 for new accounts (ADR 0075 §10), and
 *          the same median by starting point (ADR 0128 decision 8). Only the Growth route reads
 *          it (api-more): `api` bundles activation-steps-load.ts for Home's checklist, and must
 *          not carry goal-steps.ts with it (upload budget, lead 2026-12-07).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { summarizeSignupToA1, type A1MedianSummary, type SignupToA1 } from './activation-steps.ts'
import { loadActivationSteps, must } from './activation-steps-load.ts'
import { GOAL_IDS, parseGoal, type GoalId } from './goal-steps.ts'

type Db = SupabaseClient

/** A sign-up row with the owner's starting point, validated; 'none' when unset or unknown. */
export interface SignupToA1ByGoalRow extends SignupToA1 {
  goal?: GoalId | 'none'
}

/** One starting point's share of the sign-up -> A1 measure (ADR 0128 decision 8). */
export interface A1GoalSummary extends A1MedianSummary {
  goal: GoalId | 'none'
}

/**
 * The same median per starting point, for the goals that have accounts, in GOAL_IDS order and
 * 'none' last. A row without a goal counts as 'none'. The headline summary is unchanged.
 */
export function summarizeSignupToA1ByGoal(rows: readonly SignupToA1ByGoalRow[]): A1GoalSummary[] {
  const order: ReadonlyArray<GoalId | 'none'> = [...GOAL_IDS, 'none']
  return order
    .map((goal) => ({ goal, rows: rows.filter((r) => (r.goal ?? 'none') === goal) }))
    .filter((g) => g.rows.length > 0)
    .map((g) => ({ goal: g.goal, ...summarizeSignupToA1(g.rows) }))
}

/** Accounts read for the operator median; Growth only looks back 30 days. */
const MAX_NEW_ACCOUNTS = 200
const ACCOUNT_CONCURRENCY = 8

/**
 * Median minutes from sign-up to A1 for accounts (personal organizations)
 * created in the last `windowDays`, operators left out as in the company
 * funnel. Sign-up is the owner's auth created_at, else the organization's.
 */
export async function loadSignupToA1Summary(
  db: Db,
  now: Date,
  windowDays = 30,
): Promise<A1MedianSummary & { windowDays: number; byGoal: A1GoalSummary[] }> {
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString()
  const [orgsRes, operatorsRes] = await Promise.all([
    db
      .from('organizations')
      .select('id, owner_id, created_at')
      .eq('is_personal', true)
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .limit(MAX_NEW_ACCOUNTS),
    db.from('operator_users').select('user_id'),
  ])
  must(orgsRes, 'organizations')
  must(operatorsRes, 'operators')
  const operators = new Set(((operatorsRes.data ?? []) as Array<{ user_id: string }>).map((o) => o.user_id))
  const orgs = ((orgsRes.data ?? []) as Array<{ id: string; owner_id: string | null; created_at: string }>).filter(
    (o) => !(o.owner_id && operators.has(o.owner_id)),
  )

  const rows: SignupToA1ByGoalRow[] = []
  for (let i = 0; i < orgs.length; i += ACCOUNT_CONCURRENCY) {
    const batch = await Promise.all(
      orgs.slice(i, i + ACCOUNT_CONCURRENCY).map(async (o): Promise<SignupToA1ByGoalRow> => {
        let signedUpAt = o.created_at
        let goal: GoalId | 'none' = 'none'
        if (o.owner_id) {
          const { data } = await db.auth.admin.getUserById(o.owner_id)
          if (data?.user?.created_at) signedUpAt = data.user.created_at
          // ADR 0128: the owner's starting point, a preference the person wrote; read, never trusted.
          const picked = (data?.user?.user_metadata as { mushi_goal?: { id?: unknown } } | undefined)?.mushi_goal
          goal = parseGoal(picked?.id) ?? 'none'
        }
        const steps = await loadActivationSteps(db, o.id)
        return { signedUpAt, a1At: steps.a1.at, goal }
      }),
    )
    rows.push(...batch)
  }
  return { ...summarizeSignupToA1(rows), windowDays, byGoal: summarizeSignupToA1ByGoal(rows) }
}
