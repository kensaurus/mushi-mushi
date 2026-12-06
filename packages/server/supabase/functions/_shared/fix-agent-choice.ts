/**
 * FILE: packages/server/supabase/functions/_shared/fix-agent-choice.ts
 * PURPOSE: Which coding agent writes an app's fixes (project_settings.autofix_agent), as a person
 *          chooses it in the console, and how a dispatch resolves it.
 *
 * user-walk 2026-12-06: nothing in the console wrote autofix_agent, so an app stayed on the
 * default (Mushi Mushi's fixer) even when it had a working Cursor key, and switching took a
 * database edit. One rule for the choices and one for the agent a dispatch runs, used by the
 * fix-agent route and the fix-worker alike.
 */

/** The agents a person can choose for an app's fixes (each has a dispatch path today). */
export const FIX_AGENT_CHOICES = ['claude_code', 'cursor_cloud', 'github_cloud_agent'] as const
export type FixAgentChoice = (typeof FIX_AGENT_CHOICES)[number]

export function isFixAgentChoice(v: unknown): v is FixAgentChoice {
  return typeof v === 'string' && (FIX_AGENT_CHOICES as readonly string[]).includes(v)
}

/**
 * The agent a dispatch runs: its own override first, then the app's choice, then Mushi Mushi's
 * fixer. 'auto' means no override, and the legacy 'rest_worker' is the fixer's REST name.
 */
export function resolveRequestedAgent(override: unknown, settingsAgent: unknown): string {
  const norm = (a: unknown): string | null => {
    if (typeof a !== 'string' || !a || a === 'auto') return null
    return a === 'rest_worker' ? 'rest_fix_worker' : a
  }
  return norm(override) ?? norm(settingsAgent) ?? 'claude_code'
}
