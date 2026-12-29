/**
 * FILE: apps/admin/src/components/mcp/McpStatusBanner.tsx
 * PURPOSE: Connect: whether an editor can talk to the open app. Editor agents says it in its own line (mcpLead.ts).
 */

import { NoAppState } from '../NoAppState'
import { Btn, formatRelative } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import { StatusGlyph } from '../signal/StatusGlyph'
import type { McpStats } from './types'

/**
 * Lands on Your projects at the app's mint control with the mcp:read preset
 * chosen, as the copy says. A bare /projects opened Overview with "SDK
 * ingest" preselected, so following the banner minted another SDK-only key
 * and the banner stayed (QA bug 132).
 */
export function mintMcpKeyHref(projectId?: string | null): string {
  const base = '/projects?tab=list&keyScope=mcp-read'
  return projectId ? `${base}&project=${encodeURIComponent(projectId)}#mint-key-${projectId}` : base
}

interface Props {
  stats: McpStats
  /** False for a member or viewer: this app's keys are not theirs to make, their own account key is. */
  mayMakeKey?: boolean
}

export function McpStatusBanner({ stats, mayMakeKey = true }: Props) {
  const copy = usePageCopy('/mcp')
  const actions = copy?.actionLabels ?? {}
  const priority = stats.topPriority
  const label = stats.topPriorityLabel

  const makeKey = (words: string, variant: 'primary' | 'ghost') =>
    mayMakeKey ? (
      <Btn kind="open" to={mintMcpKeyHref(stats.projectId)} size="sm" variant={variant} className="shrink-0 whitespace-nowrap">{words}</Btn>
    ) : (
      <Btn kind="open" to="/mcp?tab=setup#mcp-account-key" size="sm" variant={variant} className="shrink-0 whitespace-nowrap">Use an account key</Btn>
    )

  if (!stats.hasAnyProject) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="make a key for your editor" />
    )
  }

  if (priority === 'endpoint_mismatch') {
    return (
      <StatusBannerShell
        tone="warn"
        title="Your editor talks to a different Mushi Mushi server"
        subtitle={
          label ??
          `Your editor last called ${stats.lastSeenEndpointHost}, not ${stats.expectedEndpointHost}. Copy the snippet again.`
        }
      />
    )
  }

  if (priority === 'report_only_keys') {
    // SDK keys are normal: they send bug reports. Not a failure, so a plain
    // ○ line, not a coloured banner ("4 SDK keys — no MCP scope" in red).
    const n = stats.reportOnlyKeyCount
    return (
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-xs text-fg-secondary"
        data-testid="mcp-sdk-keys-line"
      >
        <p className="flex min-w-0 items-center gap-2">
          <StatusGlyph tone="off" />
          <span className="min-w-0">
            {n} SDK {n === 1 ? 'key sends' : 'keys send'} bug reports. Your editor needs its own key.
          </span>
        </p>
        {makeKey(actions.mint ?? 'Make an editor key', 'ghost')}
      </div>
    )
  }

  if (priority === 'no_mcp_key') {
    return (
      <StatusBannerShell
        tone="brand"
        title={'No editor key yet'}
        subtitle={label}
        action={makeKey(actions.generate ?? 'Make a key', 'primary')}
      />
    )
  }

  // A set-up editor that has not called lately: a fact, not a problem. No push back to setup.
  if (priority === 'quiet') {
    return (
      <StatusBannerShell
        tone="info"
        title="No editor has called in the last 7 days"
        // Text walls round 3: the fact plus one short instruction.
        subtitle={`${stats.lastSeenAt ? `Last call ${formatRelative(stats.lastSeenAt)} · ` : ''}ask it about a report to reconnect`}
      />
    )
  }

  // A step that waits, not a fault: nothing is broken, and Editor agents says it calmly too (mcpLead.ts).
  if (priority === 'never_connected') {
    return (
      <StatusBannerShell
        tone="info"
        title={`${stats.neverConnectedCount} editor key${stats.neverConnectedCount === 1 ? '' : 's'} made, not used yet`}
        subtitle={label}
        action={
          <Btn kind="open" to="/mcp?tab=setup" size="sm" variant="primary">{actions.setup ?? 'Paste snippet'}</Btn>
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      title={'Your editor can talk to Mushi Mushi'}
      subtitle={label}
    />
  )
}
