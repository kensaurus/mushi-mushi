/**
 * One agent name per fix attempt (ADR 0131 N3/N4, live walk 2026-12-08 finding 5): the same yen-yen
 * attempt read "grok-4.7-xhigh", "latest agent mcp" and "…-local-cursor" in three places.
 */
import { describe, expect, it } from 'vitest'
import { fixAgentInSentence, fixAgentKind, fixAgentName, withAgentNames } from './fixAgentName'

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
    expect(fixAgentName({ agent: 'github_cloud_agent' })).toBe('GitHub Copilot coding agent')
    expect(fixAgentName({ agent: 'claude_code', llm_model: 'claude-sonnet-5-5' })).toBe('Mushi Mushi (Claude) · claude-sonnet-5-5')
  })

  it('an unknown kind stays as stored; nothing recorded says so', () => {
    expect(fixAgentName({ agent: 'devin' })).toBe('devin')
    expect(fixAgentName({ llm_model: 'm1' })).toBe('m1')
    expect(fixAgentName({})).toBe('Not recorded')
  })
})

// Walk r9 NEW 10: All attempts showed the raw id "claude_code", and the report page
// "Fix drafted via cursor_cloud" and "Dispatched to cursor_cloud".
describe('agent ids are never shown raw', () => {
  it('names every agent kind the server writes', () => {
    for (const id of ['claude_code', 'claude_code_agent', 'cursor_cloud', 'github_cloud_agent', 'anthropic_managed', 'rest_fix_worker', 'llm', 'mcp']) {
      const name = fixAgentKind({ agent: id })!
      expect(name).not.toMatch(/_/)
      expect(name).not.toBe(id)
    }
    // claude_code is Mushi Mushi's own fix worker calling Claude, not the Claude Code CLI.
    expect(fixAgentKind({ agent: 'claude_code' })).toBe('Mushi Mushi (Claude)')
    expect(fixAgentKind({ agent: 'claude_code_agent' })).toBe('Claude Code')
  })

  it('reads inside a sentence without a capital mid-line', () => {
    expect(fixAgentInSentence({ agent: 'mcp' })).toBe('your coding agent')
    expect(fixAgentInSentence({ agent: 'cursor_cloud' })).toBe('Cursor Cloud')
    expect(fixAgentInSentence({})).toBeNull()
  })

  it('names the agent in a stored "Dispatched to" event, and leaves other text alone', () => {
    expect(withAgentNames('Dispatched to cursor_cloud')).toBe('Dispatched to Cursor Cloud')
    expect(withAgentNames('Dispatched to claude_code')).toBe('Dispatched to Mushi Mushi (Claude)')
    expect(withAgentNames('Dispatched to devin')).toBe('Dispatched to devin')
    expect(withAgentNames('Fix completed')).toBe('Fix completed')
  })
})
