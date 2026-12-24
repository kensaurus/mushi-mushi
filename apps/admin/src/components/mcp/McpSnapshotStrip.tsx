/**
 * FILE: McpSnapshotStrip.tsx
 * PURPOSE: Editor agents status: is your editor talking to Mushi, and when did
 *          it last call (PageStatus, P1). Key scopes stay on the Setup tab.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PageStatus } from '../ui'
import type { McpStats } from './types'
import { formatRelative } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { mcpToolCountLine } from '../../lib/mcpPageHelpers'
import { appKeysHref } from '../../lib/projectKeys'
import { LINK_ACCENT } from '../../lib/chipTone'
import { editorCallIsConnected } from './connectedEditors'

interface Props {
  stats: McpStats
  statsFetchedAt: string | null
  statsValidating?: boolean
}

function liveConnectedCount(stats: McpStats, now = Date.now()): number {
  if (stats.connectedKeyCount <= 0) return 0
  if (stats.lastSeenAt && !editorCallIsConnected(stats.lastSeenAt, now)) return 0
  return stats.connectedKeyCount
}

function mcpSentence(stats: McpStats, now = Date.now()): ReactNode {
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
  const start = `${pluralizeWithCount(connected, 'editor')} connected${last}`
  const end = `${tools ? `; tools: ${tools}` : ''}.${mismatch}`
  if (stats.neverConnectedCount === 0) return start + end
  // The keys no editor has called with open this app's key list, where one can be revoked.
  const idle = `${pluralizeWithCount(stats.neverConnectedCount, 'key')} not used yet`
  return (
    <>
      {start}; {stats.projectId ? <Link to={appKeysHref(stats.projectId)} className={LINK_ACCENT}>{idle}</Link> : idle}
      {end}
    </>
  )
}

export function McpSnapshotStrip({ stats, statsFetchedAt, statsValidating }: Props) {
  const connectedCount = liveConnectedCount(stats)
  // Zero-only strips hide until there is data (owner's sieve rule, ADR 0081 amended 2026-12-06):
  // the page's empty state comes first.
  if (!(stats.activeKeyCount > 0 || stats.connectedKeyCount > 0 || stats.lastSeenAt != null || stats.endpointMismatch)) return null
  return (
    <PageStatus
      ariaLabel="Editor agents status"
      tone={stats.endpointMismatch ? 'warn' : connectedCount > 0 ? 'ok' : 'neutral'}
      sentence={mcpSentence(stats)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
    />
  )
}
