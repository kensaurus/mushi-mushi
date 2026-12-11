/**
 * FILE: StorageReadout.tsx
 * PURPOSE: Evidence storage provenance — stats API ref and health probe signals.
 *
 * OVERVIEW:
 * - Connect-style readout for /storage with provider health and object counts
 *
 * DEPENDENCIES:
 * - ReadoutSection, EndpointCodeRow, DetailRows, Section, RESOLVED_EXTERNAL_API_URL
 * - StorageStats from ./types
 *
 * USAGE:
 * - Mount on StoragePage with stats from GET /v1/admin/storage/stats
 */

import { DetailRows, type DetailRowItem } from '../ui/fields'
import { EndpointCodeRow, ReadoutSection, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import type { StorageStats } from './types'
import { storageVerdict } from './storageVerdict'
import { currentHealth, type StorageHealth } from '../../lib/storageView'
import { IconGlobe, IconHealth } from '../icons'

interface Props {
  stats: StorageStats
  fetchedAt: string | null
  isValidating?: boolean
  /** Team counts by currentHealth (lib/storageView storageHealthCounts); the server's counts read an old failure as failing. */
  teamCounts?: { working: number; trouble: number; failing: number; old: number }
}

function healthTone(status: string): DetailRowItem['tone'] {
  if (status === 'healthy') return 'ok'
  if (status === 'degraded') return 'warn'
  if (status === 'failing') return 'danger'
  return 'muted'
}

export function StorageReadout({ stats, fetchedAt, isValidating, teamCounts }: Props) {
  if (!stats.projectId) return null
  const health = currentHealth(stats.activeProjectHealthStatus as StorageHealth, stats.lastHealthCheckAt)
  const oldFailure = health === 'unknown' && stats.activeProjectHealthStatus !== 'unknown'
  const team = teamCounts ?? { working: stats.healthyCount, trouble: stats.degradedCount, failing: stats.failingCount, old: 0 }

  const statsApi = `${RESOLVED_EXTERNAL_API_URL}/v1/admin/storage/stats`

  const rows: DetailRowItem[] = [
    {
      label: 'This app',
      value: stats.activeProjectConfigured
        ? `${storageVerdict(stats).chip} · ${stats.activeProjectProvider}`
        : 'Built-in storage (nothing to check)',
      // Not checked is not passing: the built-in storage reads muted, never green.
      tone: stats.activeProjectConfigured ? healthTone(health) : 'muted',
      wrap: true,
    },
    {
      label: 'Objects (active)',
      value: String(stats.activeProjectObjects),
      tone: stats.activeProjectObjects > 0 ? 'info' : 'muted',
    },
    {
      label: 'Apps with their own bucket',
      value:
        stats.configuredCount === 0
          ? 'None'
          : `${team.working} working · ${team.trouble} having trouble · ${team.failing} failing${team.old ? ` · ${team.old} not checked for over a week` : ''}`,
      tone: team.failing > 0 ? 'danger' : team.trouble > 0 ? 'warn' : team.old > 0 ? 'muted' : 'ok',
      wrap: true,
    },
    {
      label: 'Last write',
      value: stats.activeProjectLastWrite ?? 'Never',
      tone: stats.activeProjectLastWrite ? 'ok' : 'muted',
    },
    {
      label: 'Last health check',
      value: stats.lastHealthCheckAt ?? 'Never probed',
      tone: stats.lastHealthCheckAt ? 'info' : 'muted',
    },
    {
      label: 'Latest failure',
      value: stats.latestFailureError ? `${oldFailure ? 'From a check over a week old: ' : ''}${stats.latestFailureError}` : 'None',
      tone: stats.latestFailureError ? (oldFailure ? 'muted' : 'danger') : 'ok',
      wrap: true,
    },
  ]

  return (
    <ReadoutPanel title="Storage readout" freshness={{ at: fetchedAt, isValidating }}>
      <div className="grid gap-4 lg:grid-cols-2">
        <ReadoutSection title="Endpoints" icon={<IconGlobe size={14} aria-hidden />}>
          <EndpointCodeRow label="Storage stats API" url={statsApi} />
          <div className="mt-2">
            <EndpointCodeRow label="Admin API base" url={RESOLVED_EXTERNAL_API_URL} />
          </div>
        </ReadoutSection>
        <ReadoutSection title="Live signals" icon={<IconHealth size={14} aria-hidden />}>
          <DetailRows items={rows} dense />
        </ReadoutSection>
      </div>
    </ReadoutPanel>
  )
}
