/**
 * FILE: apps/admin/src/lib/mergeGates.ts
 * PURPOSE: Why the server refused a merge (ADR 0088). Every merge route runs
 *          the same gates on the PR's head: a finished AI review of that
 *          commit, CI that ran and passed, no weakened tests or protected
 *          paths. A refusal (409) lists each gate that failed in
 *          `data.gates`, and `data.overridable` says whether this person (a
 *          project owner or admin in the console) may merge past them with a
 *          reason. Older servers send only `error.message`.
 */

import type { ApiResult } from './apiEnvelope'

interface MergeGate {
  code: string
  message: string
  /** An owner or admin may merge past this gate with a reason. */
  overridable: boolean
}

export interface MergeRefusal {
  code: string | null
  message: string
  gates: MergeGate[]
  /** This person may merge past every gate listed, with a reason. */
  overridable: boolean
}

/** Short names for the gates the server knows; the server's message says the rest. */
const GATE_TITLES: Record<string, string> = {
  REVIEW_HOLD: 'The AI review says hold',
  REVIEW_PENDING: 'The AI review is still running',
  REVIEW_MISSING: 'No AI review yet',
  REVIEW_STALE: 'The AI review is about an older commit',
  CI_FAILED: 'CI failed',
  CI_PENDING: 'CI is still running',
  NO_CI: 'Nothing tested this commit',
  TESTS_WEAKENED: 'Tests were weakened',
  GITHUB_READ_FAILED: 'Mushi Mushi could not read GitHub',
  GITHUB_APP_SCOPE: 'The GitHub App lacks a permission',
  // ADR 0132: a high-risk change waits for a person's read of its diff; no override.
  DIFF_NOT_READ: 'Nobody read the diff yet',
  DIFF_READ_UNAVAILABLE: 'Mushi Mushi could not tell whether the diff was read',
  // R4-2: a high-risk merge from the console needs a fresh check; no override.
  PERSON_PROOF_REQUIRED: "Verify it's you",
  // R4-2: an AI agent's own account never merges such a change (the owner's decision, 2026-12-10).
  AGENT_ACCOUNT: 'A person decides this',
  // ADR 0088, amended 2026-12-17.
  AGENT_NEEDS_SHIP: "An AI agent's account merges only what the quality gate says to ship",
  OWNER_MERGES: 'Only the owner merges in this app',
  OWNER_RULE_UNAVAILABLE: 'Mushi Mushi could not read who may merge here',
}

export function mergeGateTitle(code: string): string | null {
  return GATE_TITLES[code] ?? null
}

function asGate(raw: unknown): MergeGate | null {
  if (!raw || typeof raw !== 'object') return null
  const g = raw as { code?: unknown; message?: unknown; overridable?: unknown }
  if (typeof g.code !== 'string' || typeof g.message !== 'string') return null
  return { code: g.code, message: g.message, overridable: g.overridable === true }
}

/** The refusal in a failed merge answer; null when the answer is a success. */
export function mergeRefusalFrom(res: Pick<ApiResult<unknown>, 'ok' | 'error' | 'data'>, fallback = 'GitHub did not merge the PR.'): MergeRefusal | null {
  if (res.ok) return null
  const data = (res.data ?? null) as { gates?: unknown; overridable?: unknown } | null
  const gates = Array.isArray(data?.gates) ? data!.gates.map(asGate).filter((g): g is MergeGate => g !== null) : []
  return {
    code: res.error?.code ?? null,
    message: res.error?.message ?? fallback,
    gates,
    overridable: data?.overridable === true && gates.some((g) => g.overridable),
  }
}

/** Whether a person (owner or admin) could get past this refusal; drives "ask an owner or admin". */
export function refusalNeedsOwner(refusal: MergeRefusal): boolean {
  return !refusal.overridable && refusal.gates.length > 0 && refusal.gates.every((g) => g.overridable)
}
