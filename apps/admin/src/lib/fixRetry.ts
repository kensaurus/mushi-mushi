/**
 * FILE: apps/admin/src/lib/fixRetry.ts
 * PURPOSE: Rules behind Retry, failure-cause filters and the Refresh-from-
 *          GitHub result on /fixes (console QA group C, 2026-10-04).
 *
 *   - QA 241: Retry sent no agent, so a failed Cursor Cloud or GitHub agent
 *     attempt silently re-ran on the project default, and analytics logged
 *     the old agent as if it were reused. The retry dialog now offers the
 *     agent, defaulting to the failed attempt's own when it can run again.
 *   - QA 88: "Refresh from GitHub" never reported a failed CI sync.
 *   - QA 94: a status link without `tab=attempts` landed on Overview.
 */

import { fixAgentKind } from './fixAgentName'

/** Agents a console retry can request (a subset of ALLOWED_AGENT_OVERRIDES). */
// Each agent by its one name (lib/fixAgentName), as the attempt rows beside this picker name it.
export const RETRY_AGENT_OPTIONS = [
  { value: 'auto', label: 'Project default agent' },
  { value: 'claude_code', label: fixAgentKind({ agent: 'claude_code' })! },
  { value: 'cursor_cloud', label: fixAgentKind({ agent: 'cursor_cloud' })! },
  { value: 'github_cloud_agent', label: fixAgentKind({ agent: 'github_cloud_agent' })! },
] as const
export type RetryAgent = (typeof RETRY_AGENT_OPTIONS)[number]['value']

/**
 * The agent a retry of this attempt should default to: the same one when the
 * dispatcher can run it again, otherwise the project default. Stored
 * `claude_code_agent` (the GitHub Actions workflow) has no dispatch path.
 */
export function retryAgentFor(storedAgent: string | null | undefined): RetryAgent {
  switch (storedAgent) {
    case 'cursor_cloud':
    case 'github_cloud_agent':
    case 'claude_code':
      return storedAgent
    case 'rest_fix_worker':
    case 'rest_worker':
    case 'llm':
      return 'claude_code'
    default:
      return 'auto'
  }
}

/** One default for several attempts: their shared agent, else the project default. */
export function commonRetryAgent(storedAgents: ReadonlyArray<string | null | undefined>): RetryAgent {
  const picks = new Set(storedAgents.map(retryAgentFor))
  return picks.size === 1 ? [...picks][0]! : 'auto'
}

/**
 * The other agent for a retry after "needs a person": the same agent gives the same answer, so the
 * dialog starts on the other one (Mushi Mushi's fixer and Cursor). Mixed or unknown: the project default.
 */
export function otherRetryAgent(storedAgents: ReadonlyArray<string | null | undefined>): RetryAgent {
  const common = commonRetryAgent(storedAgents)
  return common === 'claude_code' ? 'cursor_cloud' : common === 'cursor_cloud' ? 'claude_code' : 'auto'
}

/** The dispatch body for a retry; 'auto' sends no override, and no account id means Mushi picks who pays. */
export function retryDispatchBody(reportId: string, projectId: string | null, agent: RetryAgent, cursorKeyId?: string): string {
  return JSON.stringify({ reportId, projectId, ...(agent !== 'auto' ? { agentOverride: agent } : {}), ...(cursorKeyId ? { cursorKeyId } : {}) })
}

export interface CiRefreshResult {
  check_run_status?: string | null
  check_run_conclusion?: string | null
  merged_at?: string | null
  /** Its change reached the default branch: own merge or a batch (2026-12-05). */
  shipped_at?: string | null
  /** The merged PR a closed fix shipped in, once Mushi knows. */
  merged_via_pr_number?: number | null
  /** The answer to "It shipped in PR #N" (F1). */
  shipped?: { linked: true; release: { number: number; url: string } } | { linked: false; reason: string } | null
}

/** Why "It shipped in PR #N" was not recorded, in plain words with the next step. */
const SHIPPED_IN_REFUSALS: Record<string, string> = {
  not_named: 'That PR does not mention this fix. Add the line "Mushi report: <report id>" to its description on GitHub, then link it again.',
  not_merged: 'That PR is not merged yet. Link it after it merges.',
  not_default_branch: 'That PR merged into another branch, not the main one.',
  merged_before_fix: 'That PR merged before this fix was opened, so it cannot carry it.',
  revert: 'That PR is a revert.',
  same_pr: "That is this fix's own PR.",
  already_merged: 'This fix is already recorded as shipped.',
  sibling_merged: 'Another fix for this bug is already recorded as shipped.',
  fork_needs_owner: "That PR came from someone's fork. Only an owner or admin of this app can say it shipped the fix.",
  unreadable: "GitHub couldn't be read for that PR. Check the number and the GitHub connection, then try again.",
}

/** The toast after "It shipped in PR #N". */
export function describeShippedIn(
  n: number,
  res: { ok: boolean; data?: CiRefreshResult | null; error?: { code?: string; message?: string } | null },
): { tone: 'success' | 'error'; title: string; description?: string } {
  const s = res.ok ? res.data?.shipped : null
  if (s?.linked) return { tone: 'success', title: `Linked: shipped in #${s.release.number}`, description: 'The bug is marked fixed.' }
  if (s && !s.linked) return { tone: 'error', title: `Not linked to #${n}`, description: SHIPPED_IN_REFUSALS[s.reason] ?? SHIPPED_IN_REFUSALS.unreadable }
  if (res.error?.code === 'FORBIDDEN') return { tone: 'error', title: "You can't link this fix", description: 'Sign in to the console as an owner, admin or member of this app.' }
  return describeCiRefresh(res)
}

/** The toast after "Refresh from GitHub", success or failure. */
export function describeCiRefresh(
  res: { ok: boolean; data?: CiRefreshResult | null; error?: { code?: string; message?: string } | null },
): { tone: 'success' | 'error'; title: string; description?: string } {
  if (res.ok) {
    // A closed fix found inside a merged batch or release PR.
    if ((res.data?.shipped_at ?? res.data?.merged_at) && res.data?.merged_via_pr_number) {
      return { tone: 'success', title: `Shipped in #${res.data.merged_via_pr_number}`, description: 'Its change is in that merged PR, so the bug is marked fixed.' }
    }
    const conclusion = res.data?.check_run_conclusion
    const status = res.data?.check_run_status
    const state = conclusion
      ? `CI ${conclusion.replace(/_/g, ' ')}`
      : status
        ? `CI ${status.replace(/_/g, ' ')}`
        : 'No CI run reported for this PR yet'
    return { tone: 'success', title: 'Synced with GitHub', description: `${state}.` }
  }
  switch (res.error?.code) {
    case 'CI_SYNC_TIMEOUT':
      return { tone: 'error', title: "GitHub didn't answer in time", description: 'Try again in a minute.' }
    case 'FORBIDDEN':
      return { tone: 'error', title: "You can't refresh this fix", description: 'Ask a project owner or admin.' }
    case 'NOT_FOUND':
      return { tone: 'error', title: 'This fix no longer exists', description: 'Reload the page.' }
    case 'SERVER_MISCONFIGURED':
      return { tone: 'error', title: "CI sync isn't set up on this server", description: 'The operator needs to configure the ci-sync function.' }
    default:
      return {
        tone: 'error',
        title: "Couldn't read CI from GitHub",
        description: res.error?.message
          ? `${res.error.message}. Check the GitHub connection in Integrations, then try again.`
          : 'Check the GitHub connection in Integrations, then try again.',
      }
  }
}
