/**
 * FILE: packages/server/supabase/functions/_shared/editor-connection.ts
 * PURPOSE: Decide which editor keys count as connected.
 *
 * An editor key is connected only after a call in the last 7 days. A call from
 * days or weeks ago is a past call, not a live connection. The editor agents
 * page and the MCP project list both use this so they cannot disagree.
 */

export const EDITOR_CONNECTED_WITHIN_MS = 7 * 24 * 60 * 60 * 1000

export interface EditorKeyLike {
  scopes?: readonly string[] | null
  last_seen_at?: string | null
  last_seen_endpoint_host?: string | null
}

export interface EditorKeySummary {
  connectedKeyCount: number
  neverConnectedCount: number
  quietKeyCount: number
  lastSeenAt: string | null
  lastSeenEndpointHost: string | null
}

export type EditorAgentsPriority = 'healthy' | 'quiet' | 'never_connected'

function hasMcpRead(scopes: readonly string[] | null | undefined): boolean {
  const list = scopes ?? []
  return list.includes('mcp:read') || list.includes('mcp:write')
}

/** True when this call is still inside the connected window. */
export function editorLastCallIsConnected(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false
  const seen = Date.parse(lastSeenAt)
  if (!Number.isFinite(seen)) return false
  return Math.max(0, now - seen) < EDITOR_CONNECTED_WITHIN_MS
}

/**
 * Count editor keys. `connected` called within the last 7 days, `quiet` called
 * before that, `never` has no call. SDK keys (no MCP scope) are ignored.
 * `lastSeenAt` is the newest call, including a quiet one.
 */
export function summarizeEditorKeys(keys: readonly EditorKeyLike[], now = Date.now()): EditorKeySummary {
  let connectedKeyCount = 0
  let neverConnectedCount = 0
  let quietKeyCount = 0
  let lastSeenAt: string | null = null
  let lastSeenEndpointHost: string | null = null
  for (const key of keys) {
    if (!hasMcpRead(key.scopes)) continue
    const seenAt = key.last_seen_at ?? null
    if (!seenAt) {
      neverConnectedCount++
    } else if (editorLastCallIsConnected(seenAt, now)) {
      connectedKeyCount++
    } else {
      quietKeyCount++
    }
    if (seenAt && (!lastSeenAt || seenAt > lastSeenAt)) {
      lastSeenAt = seenAt
      lastSeenEndpointHost = key.last_seen_endpoint_host ?? null
    }
  }
  return { connectedKeyCount, neverConnectedCount, quietKeyCount, lastSeenAt, lastSeenEndpointHost }
}

/** The editor-agents status once scope and endpoint checks have passed. */
export function editorAgentsConnection(
  summary: EditorKeySummary,
  counts: { core: number; total: number },
): { topPriority: EditorAgentsPriority; topPriorityLabel: string } {
  if (summary.connectedKeyCount > 0) {
    const n = summary.connectedKeyCount
    return {
      topPriority: 'healthy',
      topPriorityLabel: `${n} editor${n === 1 ? '' : 's'} connected. ${counts.core} tools on by default, ${counts.total - counts.core} more if you ask.`,
    }
  }
  if (summary.quietKeyCount > 0) {
    return {
      topPriority: 'quiet',
      topPriorityLabel: 'No editor has called in the last 7 days.',
    }
  }
  const n = summary.neverConnectedCount
  return {
    topPriority: 'never_connected',
    topPriorityLabel: `${n} editor key${n === 1 ? '' : 's'} made, but no editor has used ${n === 1 ? 'it' : 'them'} yet. Paste the snippet, then ask your editor to list the Mushi Mushi tools.`,
  }
}
