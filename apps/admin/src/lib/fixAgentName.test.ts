/**
 * One agent name per fix attempt (ADR 0131 N3/N4, live walk 2026-12-08 finding 5): the same yen-yen
 * attempt read "grok-4.7-xhigh", "latest agent mcp" and "…-local-cursor" in three places.
 */
import { describe, expect, it } from 'vitest'
import { fixAgentKind, fixAgentName } from './fixAgentName'

describe('fixAgentName', () => {
  it('the live attempt: the local Cursor worker and its model', () => {
    expect(fixAgentName({ agent: 'mcp', llm_model: 'grok-4.7-xhigh', branch: 'kenji/MUSHI-2c2c9046-f101-49d4-9b2a-22031d95f7ee-local-cursor' })).toBe(
      'Cursor (local) · grok-4.7-xhigh',
    )
  })

  it('reads the engine from the CLI branch tag only, never shows the branch', () => {
    expect(fixAgentKind({ agent: 'mcp', branch: 'bugfix/MUSHI-abc-local-claude' })).toBe('Claude Code (local)')
    // A re-pushed branch carries a number after the tag.
    expect(fixAgentKind({ agent: 'mcp', branch: 'bugfix/MUSHI-abc-local-claude-3' })).toBe('Claude Code (local)')
    // A fix the user's own editor sent through MCP has no local branch tag.
    expect(fixAgentName({ agent: 'mcp', llm_model: null, branch: 'fix/cart-total' })).toBe('Your coding agent')
    expect(fixAgentName({ agent: 'mcp', branch: 'bugfix/MUSHI-abc-local-cursor' })).not.toContain('MUSHI')
  })

  it('names Mushi Mushi\'s own kinds in plain words', () => {
    expect(fixAgentName({ agent: 'cursor_cloud', llm_model: 'gpt-6.1-sol' })).toBe('Cursor Cloud · gpt-6.1-sol')
    expect(fixAgentName({ agent: 'github_cloud_agent' })).toBe('GitHub cloud agent')
    expect(fixAgentName({ agent: 'claude_code', llm_model: 'claude-sonnet-5-5' })).toBe('Mushi Mushi (Claude) · claude-sonnet-5-5')
  })

  it('an unknown kind stays as stored; nothing recorded says so', () => {
    expect(fixAgentName({ agent: 'devin' })).toBe('devin')
    expect(fixAgentName({ llm_model: 'm1' })).toBe('m1')
    expect(fixAgentName({})).toBe('Not recorded')
  })
})
