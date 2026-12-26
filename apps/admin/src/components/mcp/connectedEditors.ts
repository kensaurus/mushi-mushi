/**
 * FILE: apps/admin/src/components/mcp/connectedEditors.ts
 * PURPOSE: The editors that actually talk to Mushi, for the top of Editor
 *          agents (console journeys 2026-10-27): every live key with an MCP
 *          scope, newest call first and the ones not used yet at the end. A key is
 *          connected only when that call was in the last 7 days. The same window
 *          is EDITOR_CONNECTED_WITHIN_MS in
 *          packages/server/supabase/functions/_shared/editor-connection.ts.
 *          SDK-only keys (report:write) are never an editor. Several
 *          `mushi login` keys share the label "cli-login"; a repeated name
 *          gains its key prefix so each row names one key.
 */

import type { McpKeyRow, McpStats } from './types'

/** A call inside this window counts as connected. Matches the server helper. */
const EDITOR_CONNECTED_WITHIN_MS = 7 * 24 * 60 * 60 * 1000

export interface ConnectedEditor {
  id: string
  name: string
  /** Null: a key made and not used yet. */
  lastCallAt: string | null
  madeAt: string
  host: string | null
  canWrite: boolean
  /** True only when lastCallAt is inside the last 7 days. */
  connected: boolean
}

export function editorCallIsConnected(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false
  const seen = Date.parse(lastSeenAt)
  if (!Number.isFinite(seen)) return false
  return Math.max(0, now - seen) < EDITOR_CONNECTED_WITHIN_MS
}

/**
 * A payload that still treats any past call as connected is rewritten when
 * the newest call is older than 7 days, so the page cannot say CONNECTED.
 */
export function editorConnectionView(stats: McpStats, now = Date.now()): McpStats {
  const called = Boolean(stats.lastSeenAt)
  const live = editorCallIsConnected(stats.lastSeenAt, now)
  if (!called || live) return stats
  if (stats.connectedKeyCount === 0 && stats.topPriority !== 'healthy') return stats
  return {
    ...stats,
    connectedKeyCount: 0,
    topPriority: stats.topPriority === 'healthy' ? 'quiet' : stats.topPriority,
    topPriorityLabel: stats.topPriority === 'healthy' ? 'No editor has called in the last 7 days.' : stats.topPriorityLabel,
  }
}

/** The server's rule (mcp-admin.ts hasMcpRead): mcp:read or mcp:write. */
function isEditorKey(k: McpKeyRow): boolean {
  const scopes = k.scopes ?? []
  return scopes.includes('mcp:read') || scopes.includes('mcp:write')
}

function editorName(k: McpKeyRow): string {
  return k.label?.trim() || `Key ${k.key_prefix}`
}

export function connectedEditors(keys: readonly McpKeyRow[], now = Date.now()): ConnectedEditor[] {
  const rows = keys
    .filter((k) => k.is_active && !k.revoked && isEditorKey(k))
    .map((k) => ({
      id: k.id,
      name: editorName(k),
      lastCallAt: k.last_seen_at ?? null,
      madeAt: k.created_at,
      host: k.last_seen_endpoint_host ?? null,
      canWrite: (k.scopes ?? []).includes('mcp:write'),
      prefix: k.key_prefix.trim(),
    }))
    .sort((a, b) => (b.lastCallAt ?? '').localeCompare(a.lastCallAt ?? ''))

  const nameCount = new Map<string, number>()
  for (const row of rows) nameCount.set(row.name, (nameCount.get(row.name) ?? 0) + 1)

  return rows.map(({ prefix, ...row }) => {
    const shared = (nameCount.get(row.name) ?? 0) > 1
    const name = shared && prefix && !row.name.includes(prefix) ? `${row.name} · ${prefix}` : row.name
    return { ...row, name, connected: editorCallIsConnected(row.lastCallAt, now) }
  })
}

/**
 * Visible last-call phrases. A shared relative phrase ("last week") hides
 * which key called when, so those rows also get `stamp` (a calendar time).
 */
export function distinctCallPhrases(
  isos: readonly string[],
  phrase: (iso: string) => string,
  stamp: (iso: string) => string,
): string[] {
  const phrases = isos.map((iso) => phrase(iso))
  const count = new Map<string, number>()
  for (const p of phrases) count.set(p, (count.get(p) ?? 0) + 1)
  return phrases.map((p, i) => {
    if ((count.get(p) ?? 0) < 2) return p
    const extra = stamp(isos[i] ?? '').trim()
    if (!extra || p.includes(extra)) return p
    return `${p} · ${extra}`
  })
}

/** Key health in one line instead of six tiles. Unused keys are said once, in the status line, with their link. */
export function keyHealthLine(stats: Pick<McpStats, 'activeKeyCount' | 'mcpReadKeyCount' | 'mcpWriteKeyCount' | 'reportOnlyKeyCount'>): string {
  if (stats.activeKeyCount === 0) return 'No keys yet. Connecting an editor makes one for you.'
  const write = stats.mcpWriteKeyCount > 0 ? ` (${stats.mcpWriteKeyCount} of them can also start fixes)` : ''
  const parts = [`${stats.mcpReadKeyCount} for editors${write}`]
  if (stats.reportOnlyKeyCount > 0) parts.push(`${stats.reportOnlyKeyCount} only ${stats.reportOnlyKeyCount === 1 ? 'sends' : 'send'} bug reports from your app`)
  return `${stats.activeKeyCount} ${stats.activeKeyCount === 1 ? 'key' : 'keys'}: ${parts.join(', ')}.`
}
