import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'

import {
  AutofixBudgetUnavailableError,
  budgetSnapshot,
  checkAutofixBudget,
  dispatchTrigger,
  FIX_RESERVE_FLOOR_USD,
  fixReserveFromRows,
  isSiblingDispatch,
  validateSpendLimit,
} from '../_shared/autofix-budget.ts'
import { USAGE_UNKNOWN } from '../_shared/llm-cost.ts'
import { siblingDispatchRow } from '../_shared/sibling-dispatch.ts'

type Row = Record<string, unknown>

/**
 * In-memory stand-in for the tables the budget reads. eq / neq / in / gte / range
 * are applied to the rows, so the tests check the real query, not a canned count.
 */
// deno-lint-ignore no-explicit-any
function fakeDb(tables: { llm_invocations?: Row[]; fix_dispatch_jobs?: Row[] }, fail: Partial<Record<string, string>> = {}): any {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = []
      let page: [number, number] = [0, Infinity]
      // deno-lint-ignore no-explicit-any
      const b: any = {
        select: () => b,
        limit: () => b,
        order: () => b,
        range: (from: number, to: number) => (page = [from, to + 1], b),
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
        neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), b),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
        then(resolve: (v: unknown) => void) {
          if (fail[table]) return resolve({ data: null, error: { message: fail[table] } })
          const rows = ((tables as Record<string, Row[]>)[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(...page)
          resolve({ data: rows, error: null })
        },
      }
      return b
    },
  }
}

const P = 'p1'
const today = () => new Date().toISOString()
const yesterday = () => new Date(Date.now() - 86_400_000 * 1.5).toISOString()
const job = (id: string, over: Row = {}): Row => ({
  id,
  project_id: P,
  status: 'completed',
  created_at: today(),
  dispatch_metadata: {},
  ...over,
})
const spend = (usd: number): Row => ({ project_id: P, function_name: 'fix-worker', created_at: today(), cost_usd: usd })

const CAPS = { autofix_max_spend_usd: 2, autofix_max_dispatches_per_day: 3, autofix_approval_cost_threshold_usd: null }

Deno.test('a daily cap of 3 allows exactly 3 automatic dispatches', async () => {
  // The dispatch being checked is already a row; prior ones are counted.
  const rows = [job('a'), job('b'), job('current', { status: 'running' })]
  const third = await checkAutofixBudget(fakeDb({ fix_dispatch_jobs: rows }), P, CAPS, {
    trigger: 'automatic',
    excludeDispatchId: 'current',
  })
  assertEquals(third.dispatchesToday, 2)
  assertEquals(third.allowed, true)

  const fourth = await checkAutofixBudget(
    fakeDb({ fix_dispatch_jobs: [...rows.slice(0, 2), job('c'), job('current', { status: 'running' })] }),
    P,
    CAPS,
    { trigger: 'automatic', excludeDispatchId: 'current' },
  )
  assertEquals(fourth.dispatchesToday, 3)
  assertEquals(fourth.allowed, false)
  assert(fourth.reason?.includes('quota'))
})

Deno.test('the daily count skips skipped, manual, other-project and earlier-day dispatches', async () => {
  const rows = [
    job('skipped', { status: 'skipped' }),
    job('manual', { dispatch_metadata: { trigger: 'manual' } }),
    job('other', { project_id: 'p2' }),
    job('old', { created_at: yesterday() }),
    job('auto'),
  ]
  const check = await checkAutofixBudget(fakeDb({ fix_dispatch_jobs: rows }), P, CAPS, { trigger: 'automatic' })
  assertEquals(check.dispatchesToday, 1)
})

Deno.test("sibling fan-out jobs count against the parent project's caps", async () => {
  const sibling = (id: string): Row => ({
    id,
    created_at: today(),
    ...siblingDispatchRow({
      projectId: P,
      reportId: 'r1',
      coordinationId: 'c1',
      sibling: { id: `repo-${id}`, repo_url: `https://github.com/o/${id}` },
      prUrl: 'https://github.com/o/front/pull/1',
      siblingCount: 3,
    }),
    status: 'completed',
  })
  // A primary plus two siblings already ran today; the third sibling is checked.
  const rows = [job('primary'), sibling('s1'), sibling('s2'), { ...sibling('s3'), status: 'running' }]
  const check = await checkAutofixBudget(fakeDb({ fix_dispatch_jobs: rows }), P, CAPS, {
    trigger: dispatchTrigger(sibling('s3').dispatch_metadata),
    excludeDispatchId: 's3',
  })
  assertEquals(check.trigger, 'automatic')
  assertEquals(check.dispatchesToday, 3)
  assertEquals(check.allowed, false)

  // Sibling LLM spend is fix-worker spend of the same project.
  const spent = await checkAutofixBudget(
    fakeDb({ llm_invocations: [spend(1.5), spend(0.75)], fix_dispatch_jobs: [] }),
    P,
    CAPS,
    { trigger: 'automatic' },
  )
  assertEquals(spent.allowed, false)
  assert(spent.reason?.includes('spend ceiling'))
})

Deno.test('automatic dispatch is blocked once the 30-day spend cap is reached', async () => {
  const check = await checkAutofixBudget(fakeDb({ llm_invocations: [spend(1.5), spend(0.75)] }), P, CAPS, { trigger: 'automatic' })
  assertEquals(check.allowed, false)
  assert(check.reason?.includes('spend ceiling'))
  assertEquals(check.capExceeded, true)
})

Deno.test('manual dispatch proceeds past the caps and reports the 30-day spend', async () => {
  const check = await checkAutofixBudget(
    fakeDb({ llm_invocations: [spend(1.5), spend(0.75)], fix_dispatch_jobs: [job('a'), job('b'), job('c')] }),
    P,
    CAPS,
    { trigger: 'manual' },
  )
  assertEquals(check.allowed, true)
  assertEquals(check.capExceeded, true)
  assertEquals(check.spendUsd30d, 2.25)
  assertEquals(check.maxSpendUsd, 2)
  const snap = budgetSnapshot(check)
  assertEquals(snap.trigger, 'manual')
  assertEquals(snap.spend_usd_30d, 2.25)
  assertEquals(snap.cap_exceeded, true)
})

Deno.test('the approval gate applies to manual and automatic dispatches alike', async () => {
  const caps = { ...CAPS, autofix_approval_cost_threshold_usd: 0.1 }
  const opts = { severity: 'critical', estimatedCostUsd: 0.25 }
  const auto = await checkAutofixBudget(fakeDb({}), P, caps, { ...opts, trigger: 'automatic' })
  assertEquals(auto.requiresApproval, true)
  // The caps step aside for a person; the owner's approval threshold does not.
  const manual = await checkAutofixBudget(fakeDb({}), P, caps, { ...opts, trigger: 'manual' })
  assertEquals(manual.requiresApproval, true)
  assertEquals(manual.allowed, true)
})

Deno.test('a failed budget read throws instead of reading as zero', async () => {
  await assertRejects(
    () => checkAutofixBudget(fakeDb({}, { llm_invocations: 'statement timeout' }), P, CAPS, { trigger: 'automatic' }),
    AutofixBudgetUnavailableError,
    'statement timeout',
  )
  await assertRejects(
    () => checkAutofixBudget(fakeDb({}, { fix_dispatch_jobs: 'permission denied' }), P, CAPS, { trigger: 'manual' }),
    AutofixBudgetUnavailableError,
  )
})

Deno.test('only an explicit manual trigger counts as manual', () => {
  assertEquals(dispatchTrigger({ trigger: 'manual', agent_override: 'cursor_cloud' }), 'manual')
  assertEquals(dispatchTrigger({ trigger: 'automatic' }), 'automatic')
  assertEquals(dispatchTrigger({ source: 'slack' }), 'automatic')
  assertEquals(dispatchTrigger(null), 'automatic')
})

Deno.test('a sibling job never fans out again', () => {
  assertEquals(isSiblingDispatch({ coordination_id: 'c1', dispatch_metadata: {} }), true)
  assertEquals(isSiblingDispatch({ coordination_id: null, dispatch_metadata: { target_repo_id: 'r2' } }), true)
  assertEquals(isSiblingDispatch({ coordination_id: null, dispatch_metadata: { trigger: 'manual' } }), false)
})

Deno.test('a repo a person chose means that repo only: the job never fans out', () => {
  assertEquals(
    isSiblingDispatch({ coordination_id: null, dispatch_metadata: { trigger: 'manual', target_repo_id: 'r2' } }),
    true,
  )
  assertEquals(
    isSiblingDispatch({ coordination_id: null, dispatch_metadata: { trigger: 'automatic', target_repo_id: 'r2' } }),
    true,
  )
  assertEquals(
    isSiblingDispatch({ coordination_id: 'c1', dispatch_metadata: { trigger: 'manual', target_repo_id: 'r2' } }),
    true,
  )
})

Deno.test('spend limits: positive numbers (whole for the daily cap) or null', () => {
  assertEquals(validateSpendLimit('autofix_max_spend_usd', 2), { ok: true, value: 2 })
  assertEquals(validateSpendLimit('autofix_max_spend_usd', 2.345), { ok: true, value: 2.35 })
  assertEquals(validateSpendLimit('monthly_llm_budget_usd', null), { ok: true, value: null })
  assertEquals(validateSpendLimit('autofix_max_dispatches_per_day', 3), { ok: true, value: 3 })
  assertEquals(validateSpendLimit('autofix_max_dispatches_per_day', 1.5).ok, false)
  assertEquals(validateSpendLimit('autofix_max_dispatches_per_day', 0).ok, false)
  assertEquals(validateSpendLimit('autofix_approval_cost_threshold_usd', 0).ok, false)
  assertEquals(validateSpendLimit('monthly_llm_budget_usd', -5).ok, false)
  assertEquals(validateSpendLimit('monthly_llm_budget_usd', '5').ok, false)
  assertEquals(validateSpendLimit('monthly_llm_budget_usd', 1_000_000).ok, false)
})

Deno.test('an unpriced fix-worker call adds no dollars and is counted instead of reading as $0', async () => {
  const check = await checkAutofixBudget(
    fakeDb({ llm_invocations: [spend(0.5), { ...spend(0), cost_usd: null }] }),
    P,
    CAPS,
    { trigger: 'manual' },
  )
  assertEquals(check.spendUsd30d, 0.5)
  assertEquals(check.unpricedCalls30d, 1)
  assertEquals(budgetSnapshot(check).unpriced_calls_30d, 1)
})

Deno.test('the fix reserve stays at its floor until 20 priced attempts, then is their p95', () => {
  const few = Array.from({ length: 19 }, (_, i) => ({ report_id: `r${i}`, cost_usd: 0.01 }))
  assertEquals(fixReserveFromRows(few), { usd: FIX_RESERVE_FLOOR_USD, samples: 19, source: 'floor' })

  // 20 attempts costing $0.01 … $0.20; nearest-rank p95 is the 19th: $0.19.
  const many = Array.from({ length: 20 }, (_, i) => ({ report_id: `r${i}`, cost_usd: (i + 1) / 100 }))
  assertEquals(fixReserveFromRows(many), { usd: 0.19, samples: 20, source: 'p95' })

  // One attempt is the summed spend of its report; unpriced rows are skipped.
  const split = [
    ...many,
    { report_id: 'r0', cost_usd: 0.5 },
    { report_id: 'r1', cost_usd: null },
    { report_id: null, cost_usd: 9 },
  ]
  assertEquals(fixReserveFromRows(split).samples, 20)
  // r0 is now $0.51, the top of 20; the 19th of 20 (p95) is $0.20.
  assertEquals(fixReserveFromRows(split).usd, 0.2)
})

Deno.test('the wait names what is missing: a price can be added, token counts only leave after 30 days', async () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
  const until = (days: number) => new Date(Date.now() + (30 - days) * 86_400_000).toISOString().slice(0, 10)
  const noPrice = { ...spend(0), cost_usd: null, unpriced_reason: 'no price for this model' }
  const noCounts = (days: number) => ({ ...spend(0), cost_usd: null, unpriced_reason: USAGE_UNKNOWN, created_at: at(days) })
  const reason = async (rows: Row[]) =>
    (await checkAutofixBudget(fakeDb({ llm_invocations: rows }), P, CAPS, { trigger: 'automatic' })).approvalReason

  assertEquals(
    await reason([noPrice]),
    'The auto-fix spend cap cannot be checked: 1 fix-worker call in 30 days has no price yet. Approve in console, or add the price on AI spend.',
  )
  // The newest call decides the date, in whatever order the rows come.
  assertEquals(
    await reason([noCounts(4), noCounts(20)]),
    'The auto-fix spend cap cannot be checked: 2 fix-worker calls came back without token counts, so the cost is unknown. ' +
      `This lasts until ${until(4)} (UTC). Approve the fixes one by one, or remove the auto-fix spend limit in Settings.`,
  )
  assertEquals(
    await reason([noPrice, noCounts(4)]),
    'The auto-fix spend cap cannot be checked: 1 fix-worker call came back without token counts, so the cost is unknown. ' +
      `This lasts until ${until(4)} (UTC), and 1 fix-worker call in 30 days has no price yet. ` +
      'Approve the fixes one by one, or remove the auto-fix spend limit in Settings.',
  )
  assertEquals(await reason([noCounts(31)]), undefined)
})

Deno.test('an automatic dispatch under a spend cap waits for a person while fix-worker spend is unpriced', async () => {
  const db = () => fakeDb({ llm_invocations: [spend(0.1), { ...spend(0), cost_usd: null }] })
  const auto = await checkAutofixBudget(db(), P, CAPS, { trigger: 'automatic' })
  assertEquals(auto.allowed, true)
  assertEquals(auto.requiresApproval, true)
  assert(auto.approvalReason?.includes('cannot be checked'))
  // No cap set: nothing to check, no approval needed.
  const uncapped = await checkAutofixBudget(db(), P, { ...CAPS, autofix_max_spend_usd: null }, { trigger: 'automatic' })
  assertEquals(uncapped.requiresApproval, false)
})
