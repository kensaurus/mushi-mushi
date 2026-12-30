// SPDX-License-Identifier: MIT
/** An error Claude Code answers with can quote the app's files: it is marked as the agent's words, so the sync cuts it. */
import { expect, it, vi } from 'vitest'
import type * as Proc from './proc.js'

vi.mock('./proc.js', async (real) => ({
  ...(await real<typeof Proc>()),
  run: async () => ({ exitCode: 1, timedOut: false, durationMs: 1, tail: '', stdout: JSON.stringify({ is_error: true, subtype: 'error_max_turns', result: 'boom DATABASE_URL=postgres://x' }) }),
}))

import { askClaudeCode } from './checker.js'
import { withoutAgentWords } from './state.js'

it('shows the error here and keeps its text off the console', async () => {
  const { error } = await askClaudeCode('Which is better?', '.', 'opus')
  expect(error).toContain('postgres://x')
  expect(withoutAgentWords(`Not scored: ${error}`)).toBe('Not scored: Claude Code reported an error (error_max_turns).')
})
