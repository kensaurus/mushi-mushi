/**
 * FILE: packages/server/src/__tests__/editor-connection.test.ts
 * PURPOSE: An editor key whose last call was over a week ago is not connected.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { editorAgentsConnection, summarizeEditorKeys } from '../../supabase/functions/_shared/editor-connection'

const NOW = Date.parse('2026-12-05T12:00:00Z')
const HOUR = 60 * 60 * 1000

describe('summarizeEditorKeys', () => {
  it('counts a call in the last 7 days as connected and an older call as quiet', () => {
    const summary = summarizeEditorKeys(
      [
        { scopes: ['mcp:read'], last_seen_at: new Date(NOW - HOUR).toISOString() },
        { scopes: ['mcp:write'], last_seen_at: new Date(NOW - 3 * 24 * HOUR).toISOString() },
        { scopes: ['mcp:write'], last_seen_at: new Date(NOW - 8 * 24 * HOUR).toISOString() },
        { scopes: ['mcp:read', 'mcp:write'], last_seen_at: new Date(NOW - 20 * 24 * HOUR).toISOString() },
        { scopes: ['mcp:read'], last_seen_at: null },
        { scopes: ['report:write'], last_seen_at: new Date(NOW - HOUR).toISOString() },
      ],
      NOW,
    )
    expect(summary.connectedKeyCount).toBe(2)
    expect(summary.quietKeyCount).toBe(2)
    expect(summary.neverConnectedCount).toBe(1)
    expect(summary.lastSeenAt).toBe(new Date(NOW - HOUR).toISOString())
  })

  it('does not call the page healthy when every editor call is over a week old', () => {
    const summary = summarizeEditorKeys(
      [{ scopes: ['mcp:read'], last_seen_at: new Date(NOW - 9 * 24 * HOUR).toISOString() }],
      NOW,
    )
    expect(editorAgentsConnection(summary, { core: 12, total: 40 })).toEqual({
      topPriority: 'quiet',
      topPriorityLabel: 'No editor has called in the last 7 days.',
    })
  })
})

describe('mcp admin stats', () => {
  it('counts connections with summarizeEditorKeys', () => {
    const src = readFileSync(new URL('../../supabase/functions/api/routes/mcp-admin.ts', import.meta.url), 'utf8')
    expect(src).toContain('summarizeEditorKeys')
    expect(src).not.toMatch(/if \(seenAt\) \{\s*connectedKeyCount\+\+/)
  })
})
