/**
 * FILE: CodeHealthReadout.tsx
 * PURPOSE: Code health ingest provenance — CI metrics endpoint and gate posture.
 */

import { DetailRows, type DetailRowItem } from '../ui/fields'
import { EndpointCodeRow, ReadoutSection, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import type { CodeHealthStats } from './CodeHealthStatsTypes'
import { IconGlobe, IconHealth } from '../icons'
import { consoleDate } from '../../lib/format'

export interface CodeHealthReadoutProps {
  stats: CodeHealthStats
  fetchedAt?: string | null
  validating?: boolean
}

export function CodeHealthReadout({ stats, fetchedAt, validating }: CodeHealthReadoutProps) {
  if (!stats.projectId) return null

  const ingestUrl = `${RESOLVED_EXTERNAL_API_URL}/v1/ingest/metrics`

  const rows: DetailRowItem[] = [
    {
      label: 'Very large files',
      value: String(stats.godFileCount),
      tone: stats.godFileCount > 0 ? 'warn' : 'ok',
    },
    {
      label: 'Findings',
      value: `${stats.errorCount} errors · ${stats.warnCount} warnings`,
      tone: stats.errorCount > 0 ? 'danger' : stats.warnCount > 0 ? 'warn' : 'ok',
    },
    {
      label: 'Latest CI run',
      value: stats.latestRunAt ? consoleDate(stats.latestRunAt, { time: true }) : 'No runs yet',
      tone: stats.hasRun ? 'ok' : 'muted',
    },
    {
      label: 'Project ref',
      value: stats.projectId,
      mono: true,
      copyable: true,
      wrap: true,
    },
  ]

  return (
    // No "Updated" time before the first CI run sent numbers (round 3).
    <ReadoutPanel title="App weight readout" freshness={stats.hasRun ? { at: fetchedAt ?? null, isValidating: validating } : undefined}>
      <p className="mb-4 text-xs leading-relaxed text-fg-muted">
        Host CI posts bundle sizes and very large files here via{' '}
        <code className="font-mono text-2xs">MUSHI_INGEST_KEY</code>. Separate from the in-app reporter SDK.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <ReadoutSection title="Endpoints" icon={<IconGlobe size={14} aria-hidden />}>
          <EndpointCodeRow label="Metrics ingest" url={ingestUrl} />
          <EndpointCodeRow label="Admin API base" url={RESOLVED_EXTERNAL_API_URL} />
        </ReadoutSection>
        <ReadoutSection title="Live signals" icon={<IconHealth size={14} aria-hidden />}>
          <DetailRows items={rows} dense />
        </ReadoutSection>
      </div>
    </ReadoutPanel>
  )
}
