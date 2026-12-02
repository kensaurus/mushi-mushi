/**
 * FILE: packages/server/supabase/functions/_shared/mcp-editor-connection.ts
 * PURPOSE: When an editor key counts as connected on Editor agents (/mcp).
 *
 * A key that has called at least once used to count forever, so a last call
 * days or weeks ago still read as connected. Connected matches a fresh
 * heartbeat: a call in the last 24 hours (apps/admin HEARTBEAT_FRESH_MS).
 *
 * Pure: no imports, no env. The stats route and GET /v1/admin/mcp/projects
 * both use it.
 */

/** A call newer than this is a live editor connection. */
export const EDITOR_CONNECTED_MS = 24 * 60 * 60 * 1000

export function editorCallIsConnected(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false
  const seen = Date.parse(lastSeenAt)
  if (!Number.isFinite(seen)) return false
  // A clock slightly ahead of this process is still a live call.
  return Math.max(0, now - seen) < EDITOR_CONNECTED_MS
}

export interface EditorKeyLike {
  scopes?: string[] | null
  last_seen_at?: string | null
  last_seen_endpoint_host?: string | null
}

export interface EditorKeyTally {
  mcpReadKeyCount: number
  mcpWriteKeyCount: number
  connectedKeyCount: number
  neverConnectedCount: number
  reportOnlyKeyCount: number
  lastSeenAt: string | null
  daysSinceLastSeen: number | null
  lastSeenEndpointHost: string | null
}

/** Counts for one app's active keys. `lastSeenAt` is the newest call, including one that is no longer connected. */
export function tallyEditorKeys(keys: readonly EditorKeyLike[], now = Date.now()): EditorKeyTally {
  let mcpReadKeyCount = 0
  let mcpWriteKeyCount = 0
  let connectedKeyCount = 0
  let neverConnectedCount = 0
  let reportOnlyKeyCount = 0
  let lastSeenAt: string | null = null
  let lastSeenMs = -Infinity
  let lastSeenEndpointHost: string | null = null

  for (const k of keys) {
    const scopes = k.scopes ?? []
    const mcpRead = scopes.includes('mcp:write') || scopes.includes('mcp:read')
    const mcpWrite = scopes.includes('mcp:write')
    if (mcpRead) mcpReadKeyCount++
    if (mcpWrite) mcpWriteKeyCount++
    if (!mcpRead && !mcpWrite) reportOnlyKeyCount++
    if (!mcpRead) continue

    const seenAt = k.last_seen_at ?? null
    const seenMs = seenAt ? Date.parse(seenAt) : NaN
    if (!Number.isFinite(seenMs)) {
      neverConnectedCount++
      continue
    }
    if (editorCallIsConnected(seenAt, now)) connectedKeyCount++
    if (seenMs > lastSeenMs) {
      lastSeenMs = seenMs
      lastSeenAt = seenAt
      lastSeenEndpointHost = k.last_seen_endpoint_host ?? null
    }
  }

  const daysSinceLastSeen = lastSeenAt == null
    ? null
    : Math.floor((now - new Date(lastSeenAt).getTime()) / (24 * 60 * 60 * 1000))

  return {
    mcpReadKeyCount,
    mcpWriteKeyCount,
    connectedKeyCount,
    neverConnectedCount,
    reportOnlyKeyCount,
    lastSeenAt,
    daysSinceLastSeen,
    lastSeenEndpointHost,
  }
}

export type EditorAgentsPriority =
  | 'endpoint_mismatch'
  | 'report_only_keys'
  | 'no_mcp_key'
  | 'never_connected'
  | 'quiet'
  | 'healthy'

/** The Editor agents status line. `quiet` is a real past call that is no longer connected. */
export function editorAgentsPriority(input: EditorKeyTally & {
  endpointMismatch: boolean
  expectedEndpointHost: string | null
  coreToolCount: number
  toolCount: number
}): { topPriority: EditorAgentsPriority; topPriorityLabel: string } {
  if (input.endpointMismatch) {
    return {
      topPriority: 'endpoint_mismatch',
      topPriorityLabel: `Your editor talks to ${input.lastSeenEndpointHost}, but this console is ${input.expectedEndpointHost}. Copy the snippet again.`,
    }
  }
  if (input.mcpReadKeyCount === 0 && input.reportOnlyKeyCount > 0) {
    const n = input.reportOnlyKeyCount
    return {
      topPriority: 'report_only_keys',
      topPriorityLabel: `${n} key${n === 1 ? '' : 's'} can send bug reports but cannot talk to your editor. Make an editor key on Manage apps.`,
    }
  }
  if (input.mcpReadKeyCount === 0) {
    return {
      topPriority: 'no_mcp_key',
      topPriorityLabel: 'No editor key yet. Make one, paste the snippet into your editor, then restart it.',
    }
  }
  if (input.connectedKeyCount === 0 && input.lastSeenAt) {
    const days = input.daysSinceLastSeen ?? 1
    const ago = days <= 1 ? 'over a day ago' : `${days} days ago`
    return {
      topPriority: 'quiet',
      topPriorityLabel: `Your editor last called ${ago}, so it is not connected right now. Ask it to list the Mushi tools.`,
    }
  }
  if (input.neverConnectedCount > 0 && input.connectedKeyCount === 0) {
    const n = input.neverConnectedCount
    return {
      topPriority: 'never_connected',
      topPriorityLabel: `${n} editor key${n === 1 ? '' : 's'} made, but no editor has used ${n === 1 ? 'it' : 'them'} yet. Paste the snippet, then ask your editor to list the Mushi tools.`,
    }
  }
  const n = input.connectedKeyCount
  return {
    topPriority: 'healthy',
    topPriorityLabel: `${n} editor${n === 1 ? '' : 's'} connected. ${input.coreToolCount} tools on by default, ${input.toolCount - input.coreToolCount} more if you ask.`,
  }
}
