/**
 * Editor agents counts a key as connected only after a call in the last
 * 24 hours. A call days or weeks ago is quiet, not connected.
 */
import { describe, expect, it } from 'vitest'
import { editorAgentsPriority, tallyEditorKeys } from '../../supabase/functions/_shared/mcp-editor-connection.ts'

const NOW = Date.parse('2026-12-03T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

describe('tallyEditorKeys', () => {
  it('counts a call from the last day as connected and a call from days ago as not', () => {
    const tally = tallyEditorKeys(
      [
        { scopes: ['mcp:read'], last_seen_at: new Date(NOW - 2 * 60 * 60 * 1000).toISOString() },
        { scopes: ['mcp:read', 'mcp:write'], last_seen_at: new Date(NOW - 14 * DAY).toISOString(), last_seen_endpoint_host: 'api.example' },
        { scopes: ['mcp:read'], last_seen_at: null },
        { scopes: ['report:write'], last_seen_at: new Date(NOW - DAY).toISOString() },
      ],
      NOW,
    )
    expect(tally.connectedKeyCount).toBe(1)
    expect(tally.neverConnectedCount).toBe(1)
    expect(tally.mcpReadKeyCount).toBe(3)
    expect(tally.reportOnlyKeyCount).toBe(1)
    expect(tally.daysSinceLastSeen).toBe(0)
    expect(editorAgentsPriority({
      ...tally,
      endpointMismatch: false,
      expectedEndpointHost: 'api.example',
      coreToolCount: 12,
      toolCount: 20,
    }).topPriority).toBe('healthy')
  })

  it('does not say connected when the only call was weeks ago', () => {
    const tally = tallyEditorKeys(
      [{ scopes: ['mcp:read'], last_seen_at: new Date(NOW - 17 * DAY).toISOString() }],
      NOW,
    )
    expect(tally.connectedKeyCount).toBe(0)
    expect(tally.neverConnectedCount).toBe(0)
    expect(tally.daysSinceLastSeen).toBe(17)
    const status = editorAgentsPriority({
      ...tally,
      endpointMismatch: false,
      expectedEndpointHost: null,
      coreToolCount: 12,
      toolCount: 20,
    })
    expect(status.topPriority).toBe('quiet')
    expect(status.topPriorityLabel).toContain('17 days ago')
    expect(status.topPriorityLabel).not.toMatch(/editor connected|editors connected/)
  })
})
