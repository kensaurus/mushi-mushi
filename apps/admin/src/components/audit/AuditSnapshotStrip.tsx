/**
 * FILE: AuditSnapshotStrip.tsx
 * PURPOSE: Audit log status (PageStatus, P1): one sentence on the last 24
 *          hours and up to three numbers, each opening the filtered log. The
 *          old strip's "Actor mix 18/0/0" ratio and its tab guide are gone;
 *          who made the changes is one bar under their number, each part
 *          opening its own list.
 */

import { StackedShareBar } from '../charts/StackedShareBar'
import { PageStatus } from '../ui'
import type { AuditStats } from './types'
import { auditLinks } from '../../lib/statCardLinks'
import { auditActionLabel } from '../../lib/auditView'

interface Props {
  stats: AuditStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  /** The newest log row's actor, as the table names it (auditActorLabel). */
  latestActor?: string | null
}

/**
 * @internal Exported for tests.
 * The sentence says what the numbers beside it do not (round-2 review
 * 2026-11-18): "2 changes in the last 24 hours. No failures." only repeated
 * the tiles, so it now names the latest change and who made it.
 */
export function auditSentence(stats: AuditStats, latestActor?: string | null): string {
  if (stats.totalEvents === 0) return 'Nothing recorded yet. Every settings change, key rotation and fix shows up here.'
  if (stats.failCount24h > 0) return 'Failed actions in the last 24 hours need a look.'
  // The same actor label as the table row (2026-11-19: "by Mushi Mushi" here, "Test" in the row):
  // the row's name first, then the stats email, and "Mushi Mushi" only when neither knows anyone.
  const who = latestActor ?? stats.latestActorEmail ?? 'Mushi Mushi'
  const latest = stats.latestAction ? `Latest: ${auditActionLabel(stats.latestAction)} by ${who}.` : ''
  if (stats.events24h === 0) return `No changes in the last 24 hours.${latest ? ` ${latest}` : ''}`
  return latest || 'Changes in the last 24 hours are below.'
}

export function AuditSnapshotStrip({ stats, statsFetchedAt, statsValidating, latestActor = null }: Props) {
  const who = [
    { key: 'human', label: 'by people', value: stats.humanCount24h, barClass: 'bg-part-teal-1', textClass: 'text-part-teal-1', glyph: '●', to: auditLinks.humanActors },
    { key: 'agent', label: 'by agents', value: stats.agentCount24h, barClass: 'bg-part-teal-3', textClass: 'text-part-teal-3', glyph: '■', to: auditLinks.agentActors },
    { key: 'system', label: 'by jobs and webhooks', value: stats.systemCount24h, barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '▲', to: auditLinks.systemActors },
  ]
  return (
    <PageStatus
      ariaLabel="Audit log status"
      tone={stats.failCount24h > 0 ? 'danger' : stats.warnCount24h > 0 ? 'warn' : 'ok'}
      sentence={auditSentence(stats, latestActor)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      // Two numbers: the all-time total is the Log tab's count, shown once.
      metrics={[
        { label: 'Changes, last 24 hours', value: stats.events24h, to: auditLinks.events24h, hint: 'Every recorded change in the last 24 hours.',
          visual: stats.events24h > 0 ? <StackedShareBar className="max-w-96" ariaLabel="Who made the changes" segments={who} /> : undefined },
        {
          label: 'Failures, last 24 hours',
          value: stats.failCount24h,
          to: auditLinks.failures,
          tone: stats.failCount24h > 0 ? 'danger' : 'neutral',
          hint: 'Failed fixes and disconnected integrations in the last 24 hours.',
        },
      ]}
    />
  )
}
