/**
 * FILE: packages/server/supabase/functions/_shared/goal-steps.ts
 * PURPOSE: Home's First steps for the starting point a person picked (ADR 0128).
 *          Each goal has at most five steps, every one "done" from a row Mushi
 *          already keeps (goal-steps-load.ts reads them). A1-A3 come from the
 *          account's activation steps (activation-steps.ts), unchanged.
 *
 *          The goal is a preference the client sends (`?goal=`), read from user
 *          metadata the person can write: it only picks which steps to show,
 *          never access, roles, plan or billing (ADR 0128 decision 2).
 *
 *          Optional rows never count toward `next` or `complete`, so a step
 *          Mushi cannot see (or one a person may skip) never pins the card.
 *
 * Pure: no Deno globals, so vitest imports it.
 */

import type { ActivationSteps } from './activation-steps.ts'

export const GOAL_IDS = ['web', 'pr_check', 'mobile', 'agent', 'self_host', 'explore'] as const
export type GoalId = (typeof GOAL_IDS)[number]

/** A goal id from untrusted input (a query string, user metadata), or null. */
export function parseGoal(v: unknown): GoalId | null {
  return typeof v === 'string' && (GOAL_IDS as readonly string[]).includes(v) ? (v as GoalId) : null
}

export interface GoalSignals {
  /** The account's A1-A3 (null when the read failed: those rows read as open). */
  activation: ActivationSteps | null
  /** An SDK key of this app checked in (setup step `sdk_installed`). */
  sdkInstalled: boolean
  /** setup step `github_connected` (setup-signals.ts). */
  githubConnected: boolean
  /** project_settings.pr_check_mode is not 'off'. */
  prCheckOn: boolean
  /** The first Mushi check posted to GitHub (pr_checks done with a check_run_id). */
  prCheckPostedAt: string | null
  /** A check compared screens (pr_checks.screens_run_id set). */
  prCheckScreens: boolean
  /** pr_check_mode is 'block'. */
  prCheckBlock: boolean
  /** The first SDK check-in from a native shell (project_api_key_origins, origin_kind native). */
  nativeOriginAt: string | null
  /** The first MCP tool call that worked (mcp_tool_invocations, status ok). */
  mcpOkAt: string | null
  /** The first get_fix_context / get_report_detail that worked. */
  mcpFixContextAt: string | null
  /** A model key for this app (byok_keys, anthropic or openai). */
  byokKey: boolean
  /** The person's local worker's last heartbeat within 7 days. */
  workerSeenAt: string | null
}

export interface GoalStepRow {
  id: string
  done: boolean
  at: string | null
  optional?: true
}

export interface GoalSteps {
  goal: GoalId
  rows: GoalStepRow[]
  /** The first open required row, or null when every required row is done. */
  next: string | null
  complete: boolean
}

type RowDef = { id: string; optional?: true; read: (s: GoalSignals) => { done: boolean; at: string | null } }

const flag = (done: boolean) => ({ done, at: null })
const time = (at: string | null) => ({ done: at !== null, at })
const act = (id: 'a1' | 'a2' | 'a3'): RowDef => ({
  id,
  read: (s) => (s.activation ? { done: s.activation[id].done, at: s.activation[id].at } : { done: false, at: null }),
})

const SDK: RowDef = { id: 'sdk', read: (s) => flag(s.sdkInstalled) }
const GITHUB: RowDef = { id: 'github', read: (s) => flag(s.githubConnected) }

/** ADR 0128 decision 4, in order. */
export const GOAL_ROWS: Readonly<Record<GoalId, readonly RowDef[]>> = {
  web: [SDK, act('a1'), GITHUB, act('a2'), act('a3')],
  pr_check: [
    GITHUB,
    { id: 'check_on', read: (s) => flag(s.prCheckOn) },
    { id: 'check_posted', read: (s) => time(s.prCheckPostedAt) },
    { id: 'check_screens', optional: true, read: (s) => flag(s.prCheckScreens) },
    { id: 'check_block', optional: true, read: (s) => flag(s.prCheckBlock) },
  ],
  mobile: [SDK, act('a1'), { id: 'native', read: (s) => time(s.nativeOriginAt) }, act('a2'), act('a3')],
  agent: [
    { id: 'editor', read: (s) => time(s.mcpOkAt) },
    SDK,
    act('a1'),
    { id: 'fix_context', read: (s) => time(s.mcpFixContextAt) },
    act('a3'),
  ],
  self_host: [
    { id: 'model_key', read: (s) => flag(s.byokKey) },
    { id: 'worker', read: (s) => time(s.workerSeenAt) },
    act('a1'),
    act('a3'),
  ],
  explore: [act('a1'), act('a2'), act('a3')],
}

export function computeGoalSteps(goal: GoalId, signals: GoalSignals): GoalSteps {
  const rows: GoalStepRow[] = GOAL_ROWS[goal].map((d) => {
    const r = d.read(signals)
    return d.optional ? { id: d.id, done: r.done, at: r.at, optional: true } : { id: d.id, done: r.done, at: r.at }
  })
  const next = rows.find((r) => !r.optional && !r.done)?.id ?? null
  return { goal, rows, next, complete: next === null }
}
