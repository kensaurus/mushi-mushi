import { describe, expect, it } from 'vitest'
import { splitToolDescription, toolCardChips, toolLeadClause } from './McpToolCard'

// Round-2 review (2026-11-18): 133 cards each repeated their section's chips and
// carried the raw API text in a nested grey box.
describe('toolCardChips', () => {
  it('a plain read tool carries no chips: the Read section already says it', () => {
    expect(toolCardChips({ scope: 'mcp:read', hints: { readOnly: true, idempotent: true } } as never)).toEqual([])
  })

  it('keeps the chips that differ from the section', () => {
    expect(toolCardChips({ scope: 'mcp:read', hints: { readOnly: false } } as never).map((c) => c.label)).toEqual(['writes'])
    expect(toolCardChips({ scope: 'mcp:write', hints: { destructive: true, idempotent: true } } as never).map((c) => c.label)).toEqual([
      'destructive',
      'safe to retry',
    ])
  })
})

describe('splitToolDescription', () => {
  it('leads with the first sentence and folds the API detail', () => {
    expect(splitToolDescription('List recent bug reports. Returns { reports }.')).toEqual({
      lead: 'List recent bug reports.',
      more: 'Returns { reports }.',
    })
    expect(splitToolDescription('One sentence only')).toEqual({ lead: 'One sentence only', more: null })
  })
})

// Text walls round 3 (2026-12-15): a row shows the first short clause, not a 150-word sentence.
describe('toolLeadClause', () => {
  it('stops at the first parenthesis, colon, comma or sentence end', () => {
    expect(toolLeadClause('Explain one gate finding by its id (from list_gate_findings, get_radar).')).toBe('Explain one gate finding by its id')
    expect(toolLeadClause('Return how one app got better, release by release (Plan 025).')).toBe('Return how one app got better')
    expect(toolLeadClause('List recent bug reports. Returns { reports }.')).toBe('List recent bug reports')
    expect(toolLeadClause('One clause only')).toBe('One clause only')
    // Never a one-word stub, never a bare lead-in.
    expect(toolLeadClause('Open, extend or stop the recording window. More.')).toBe('Open, extend or stop the recording window')
    expect(toolLeadClause('For each Cursor key this project can use, show spend-down mode (ADR 0028).')).toBe('For each Cursor key this project can use, show spend-down mode')
  })
})
