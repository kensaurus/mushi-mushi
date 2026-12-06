/**
 * FILE: McpSnapshotStrip.tsx
 * PURPOSE: Editor agents status: is your editor talking to Mushi, and when did
 *          it last call (PageStatus, P1). Key scopes stay on the Setup tab.
 */

import { PageStatus } from '../ui'
import { toMetrics, type PageStatusMetric, type PageStatusMetrics } from '../ui/page-status'
import type { McpStats } from './types'
import { formatRelative } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { mcpLinks } from '../../lib/statCardLinks'
import { mcpToolCountLine } from '../../lib/mcpPageHelpers'
import { editorCallIsConnected } from './connectedEditors'

interface Props {
  stats: McpStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  statLabels?: Record<string, string>
}

function liveConnectedCount(stats: McpStats, now = Date.now()): number {
  if (stats.connectedKeyCount <= 0) return 0
  if (stats.lastSeenAt && !editorCallIsConnected(stats.lastSeenAt, now)) return 0
  return stats.connectedKeyCount
}

function mcpSentence(stats: McpStats, now = Date.now()): string {
  const connected = liveConnectedCount(stats, now)
  if (connected === 0) {
    if (stats.lastSeenAt && !editorCallIsConnected(stats.lastSeenAt, now)) {
      return `No editor has called in the last 7 days. Last call ${formatRelative(stats.lastSeenAt)}.`
    }
    return stats.activeKeyCount > 0
      ? 'No editor has called Mushi Mushi yet.'
      : 'No editor is connected yet.'
  }
  const last = stats.lastSeenAt ? `, last call ${formatRelative(stats.lastSeenAt)}` : ''
  const mismatch = stats.endpointMismatch ? ' Your editor is calling a different Mushi Mushi address than this console.' : ''
  // "147 tools available" while an editor gets the 12 core tools (live walk 2026-12-01).
  const tools = mcpToolCountLine(stats)
  return `${pluralizeWithCount(connected, 'editor')} connected${last}${tools ? `; tools: ${tools}` : ''}.${mismatch}`
}

/** @internal Exported for tests: the tiles, without any that would read 0. */
export function mcpSnapshotMetrics(...tiles: Array<PageStatusMetric | null>): PageStatusMetrics {
  return toMetrics(tiles.filter((t): t is PageStatusMetric => t !== null))
}

export function McpSnapshotStrip({ stats, statsFetchedAt, statsValidating, statLabels }: Props) {
  const connectedCount = liveConnectedCount(stats)
  const idle: PageStatusMetric = {
    label: 'Keys idle',
    value: stats.neverConnectedCount,
    hint: 'Editor keys you created that no editor has called with.',
    to: mcpLinks.activeKeys,
  }
  // At 0 the sentence already says no editor has called: no "0 Connected",
  // and no "0 Keys idle" tile either (round-2 review 2026-11-18).
  const connected: PageStatusMetric | null =
    connectedCount > 0
      ? {
          label: statLabels?.connected ?? 'Editors connected',
          value: connectedCount,
          tone: 'ok',
          hint: 'Editor keys that called Mushi Mushi in the last 7 days.',
          to: mcpLinks.connected,
        }
      : null
  // No "133 Tools" tile: the Catalog tab carries that count (round-3 review 2026-11-19).
  const metrics = mcpSnapshotMetrics(connected, stats.neverConnectedCount > 0 ? idle : null)
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.activeKeyCount > 0 || stats.connectedKeyCount > 0 || stats.lastSeenAt != null || stats.endpointMismatch)) return null
  return (
    <PageStatus
      ariaLabel="Editor agents status"
      tone={stats.endpointMismatch ? 'warn' : connectedCount > 0 ? 'ok' : 'neutral'}
      sentence={mcpSentence(stats)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      metrics={metrics}
    />
  )
}
