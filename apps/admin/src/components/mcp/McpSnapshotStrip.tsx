/**
 * FILE: McpSnapshotStrip.tsx
 * PURPOSE: Editor agents, first line: is your editor talking to Mushi, when did it last call, and what is in
 *          the way (mcpLead.ts). One line; it used to be a banner with a status line under it.
 */

import { Link } from 'react-router-dom'
import { Btn, PageStatus } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { appKeysHref } from '../../lib/projectKeys'
import { LINK_ACCENT } from '../../lib/chipTone'
import { mcpLead, type McpLeadInput } from './mcpLead'
import type { McpTabId } from './types'

interface Props extends McpLeadInput {
  statsFetchedAt: string | null
  statsValidating?: boolean
  /** The open tab: a step that leads to it is not offered. */
  active?: McpTabId
  onTab?: (tab: McpTabId) => void
}

export function McpSnapshotStrip({ stats, accountKey, mayMakeKey, statsFetchedAt, statsValidating, active, onTab }: Props) {
  // Nothing read and no app: the page's empty state comes first (owner's sieve rule, ADR 0081 amended 2026-12-06).
  if (!stats.hasAnyProject && stats.projectId == null) return null
  const lead = mcpLead({ stats, accountKey, mayMakeKey })
  const idle = `${pluralizeWithCount(lead.unused, 'key')} not used yet`
  const next = lead.next && active !== 'setup' ? lead.next : null
  return (
    <PageStatus
      ariaLabel="Editor agents status"
      tone={lead.tone}
      // The keys no editor has called with open this app's key list, where one can be revoked.
      sentence={lead.unused > 0 ? (
        <>{lead.sentence}; {stats.projectId ? <Link to={appKeysHref(stats.projectId)} className={LINK_ACCENT}>{idle}</Link> : idle}.</>
      ) : lead.tone === 'ok' ? `${lead.sentence}.` : lead.sentence}
      action={next ? (
        <Btn
          kind="open"
          size="sm"
          variant="ghost"
          data-testid="mcp-next-step"
          {...(next.to === 'setup' && onTab ? { onClick: () => onTab('setup') } : { to: next.to === 'setup' ? '/mcp?tab=setup' : '/mcp?tab=setup#mcp-account-key' })}
        >
          {next.label}
        </Btn>
      ) : undefined}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
    />
  )
}
