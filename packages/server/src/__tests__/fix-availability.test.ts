/**
 * J5 (user-walk 2026-12-06): one rule for "a fix still runs when someone presses Fix it", shared by
 * Home's Needs you, the setup gap, Connections and Spend credits (who-fixes). What it reads:
 * fix-availability-db.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { fixerRunsOnRequest } from '../../supabase/functions/_shared/fix-availability.ts'

describe('fixerRunsOnRequest', () => {
  it("Mushi Mushi's fixer or GitHub's agent runs on request with a repo and fixes allowed", () => {
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'claude_code' }, true)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'confident', autofix_agent: 'github_cloud_agent' }, true)).toBe(true)
    // An unset agent is Mushi Mushi's own fixer; legacy names map to it.
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request' }, true)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'rest_fix_worker' }, true)).toBe(true)
  })

  it('needs a key-free agent, a repo, and fixes not limited to diagnosis', () => {
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'cursor_cloud' }, true, true)).toBe(true)
    expect(fixerRunsOnRequest({ autofix_mode: 'on_request', autofix_agent: 'claude_code' }, false)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_mode: 'diagnose_only', autofix_agent: 'claude_code' }, true)).toBe(false)
    // Before the mode column: autofix_enabled false is diagnose-only.
    expect(fixerRunsOnRequest({ autofix_enabled: false, autofix_agent: 'claude_code' }, true)).toBe(false)
    expect(fixerRunsOnRequest({ autofix_enabled: true, autofix_agent: 'claude_code' }, true)).toBe(true)
  })
})
