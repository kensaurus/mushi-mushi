/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/no-agent.ts
 * PURPOSE: Whether an app's repo has an open finding only a person may clean
 *          (NO_AGENT_RULES, ADR 0101), and what to say about it. Asked right
 *          before an agent starts, next to the safety stops:
 *          agent-launch-paths-ask-safety.test.ts lists every place.
 *
 * Imports no scanner: `api-more` and `api-ext` load it.
 */

import { TWO_MORE_TRIES_MS, retryTransientRead } from '../error-codes.ts'
import { AI_OPEN_STATUSES, AI_SCAN_SOURCE, NO_AGENT_RULES, parseAiOverrides } from './settings.ts'

// deno-lint-ignore no-explicit-any
type Db = any
// deno-lint-ignore no-explicit-any
type Read = (run: () => PromiseLike<any>) => PromiseLike<any>

const HIDDEN_SCRIPT = 'A hidden script in this repo can start when an agent opens it, so no agent may open the repo. Remove it by hand first: the console names the file under "Is it safe to ship?", AI and agents. Then press Scan now there.'

/** Every rule has its sentence: a new rule without one does not compile. */
const REASONS: Record<(typeof NO_AGENT_RULES)[number], string> = {
  agent_autorun_planted: HIDDEN_SCRIPT,
  skill_packed_code: HIDDEN_SCRIPT,
}

/** What a caller says when noAgentReason answers null. */
export const NO_AGENT_UNREADABLE = "Mushi Mushi could not read this app's AI and agents findings, so no agent starts yet. It asks again by itself."

/** The same, where nothing asks again by itself. */
const NO_AGENT_UNREAD = "Mushi Mushi could not read this app's AI and agents findings, so no agent started. Try again in a few minutes."

/**
 * Why no agent may open this app's repo: an open finding of NO_AGENT_RULES that nobody accepted as meant to be this way (console
 * session only, audited). False when there is none, null when it could not be read: the caller then starts nothing for this app
 * and tries again soon. `fixed` counts as open: only the next full scan proves the file is gone.
 */
export async function noAgentReason(db: Db, projectId: string, read: Read = (run) => run()): Promise<string | false | null> {
  const open: Array<{ key: string | null; reason: string }> = []
  for (const rule of NO_AGENT_RULES) {
    const { data, error } = await read(() => db
      .from('reports')
      .select('id, pattern_key')
      .eq('project_id', projectId)
      .eq('source', AI_SCAN_SOURCE)
      .like('pattern_key', `ai_scan:${rule}:%`)
      .in('status', [...AI_OPEN_STATUSES, 'fixed'])
      .limit(50))
    if (error) return null
    open.push(...((data ?? []) as Array<{ pattern_key: string | null }>).map((r) => ({ key: r.pattern_key, reason: REASONS[rule] })))
  }
  if (open.length === 0) return false
  const { data: settings, error } = await read(() => db.from('ai_scan_settings').select('overrides').eq('project_id', projectId).maybeSingle())
  if (error) return null
  const accepted = new Set((parseAiOverrides((settings as { overrides?: unknown } | null)?.overrides).accepted ?? []).map((a) => a.key))
  return open.find((r) => !r.key || !accepted.has(r.key))?.reason ?? false
}

/** Why no agent starts: a person must clean the `repo`, coding agents are `paused` or stopped, or that is `unread` (worth another try). */
export interface AgentHold {
  kind: 'repo' | 'paused' | 'unread'
  reason: string
}

/** Why an agent that starts only once (a plugin event, a skill step, a review) may not start, or null. Reads again before it gives up. */
export async function noAgentStart(db: Db, projectId: string): Promise<AgentHold | null> {
  const reason = await noAgentReason(db, projectId, (run) => retryTransientRead(run, TWO_MORE_TRIES_MS))
  if (reason === null) return { kind: 'unread', reason: NO_AGENT_UNREAD }
  return reason ? { kind: 'repo', reason } : null
}
