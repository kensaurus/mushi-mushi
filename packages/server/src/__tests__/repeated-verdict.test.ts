/**
 * FILE: repeated-verdict.test.ts
 * PURPOSE: The coding agent's same no-PR answer twice in a row stops
 *          automatic retries (r7.2, 2026-12-06). Runs that end for the
 *          machine or the account are not tries: they neither make nor
 *          break a streak.
 */

import { describe, expect, it } from 'vitest'
import { repeatedAgentVerdict } from '../../supabase/functions/_shared/repeated-verdict.ts'

const said = (category: string | null, at: string, over: Record<string, unknown> = {}) => ({
  status: 'failed',
  failure_category: category,
  error: 'Agent says this needs a person: only the owner can change this setting.',
  pr_url: null,
  created_at: at,
  ...over,
})

describe('repeatedAgentVerdict', () => {
  it('the same answer twice in a row, in any input order', () => {
    expect(repeatedAgentVerdict([said('needs_human', '2026-11-27T00:00:00Z'), said('needs_human', '2026-11-20T00:00:00Z')])).toBe('needs_human')
    expect(repeatedAgentVerdict([said('needs_human', '2026-11-20T00:00:00Z'), said('needs_human', '2026-11-27T00:00:00Z')])).toBe('needs_human')
    expect(repeatedAgentVerdict([said('not_actionable', '2026-11-20T00:00:00Z'), said('not_actionable', '2026-11-27T00:00:00Z')])).toBe('not_actionable')
  })

  it('one answer, two different answers, an older streak broken by a PR, or no verdict: null', () => {
    expect(repeatedAgentVerdict([said('needs_human', '2026-11-27T00:00:00Z')])).toBeNull()
    expect(repeatedAgentVerdict([said('needs_human', '2026-11-20T00:00:00Z'), said('wrong_repo', '2026-11-27T00:00:00Z')])).toBeNull()
    expect(
      repeatedAgentVerdict([
        said('needs_human', '2026-11-10T00:00:00Z'),
        said('needs_human', '2026-11-20T00:00:00Z'),
        said(null, '2026-11-27T00:00:00Z', { status: 'completed', pr_url: 'https://github.com/o/r/pull/9' }),
      ]),
    ).toBeNull()
    expect(repeatedAgentVerdict([said('agent_error', '2026-11-20T00:00:00Z'), said('agent_error', '2026-11-27T00:00:00Z')])).toBeNull()
  })

  it('a stop, a reaped run, a machine failure, an account out of usage or a rate limit is skipped', () => {
    const streak = (between: Record<string, unknown>) =>
      repeatedAgentVerdict([said('needs_human', '2026-11-20T00:00:00Z'), said('agent_error', '2026-11-24T00:00:00Z', between), said('needs_human', '2026-11-27T00:00:00Z')])
    expect(streak({ error: 'Reaped: the local agent run (mushi work) sent no result within 90 min.' })).toBe('needs_human')
    expect(streak({ error: 'mushi work stopped by SIGTERM' })).toBe('needs_human')
    expect(streak({ error: 'mushi work infra: the worktree could not be created' })).toBe('needs_human')
    expect(streak({ error: "You've hit your usage limit" })).toBe('needs_human')
    expect(streak({ error: 'Weekly limit reached' })).toBe('needs_human')
    expect(streak({ failure_category: 'llm_rate_limit', error: 'busy' })).toBe('needs_human')
    // A real failure in between breaks it.
    expect(streak({ error: 'The tests failed on the change' })).toBeNull()
  })
})
