/**
 * FILE: IntegrationsProvenanceReadout.tsx
 * PURPOSE: Platform integration provenance — GitHub repo URL, probe API, and
 *          connection counts from live integration stats.
 */

import { DetailRows, type DetailRowItem } from '../ui/fields'
import { EndpointCodeRow, ReadoutSection, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import type { IntegrationStats } from './types'
import { IconGit, IconGlobe, IconHealth } from '../icons'
import { consoleDate } from '../../lib/format'
import { HelpNote } from '../ui/HelpNote'

export interface IntegrationsProvenanceReadoutProps {
  stats: IntegrationStats
  githubRepoUrl: string | null
  fetchedAt: string | null
  validating?: boolean
}

export function IntegrationsProvenanceReadout({
  stats,
  githubRepoUrl,
  fetchedAt,
  validating,
}: IntegrationsProvenanceReadoutProps) {
  if (!stats.projectId) return null

  const platformProbeUrl = `${RESOLVED_EXTERNAL_API_URL}/v1/admin/health/integration/github`

  const signalRows: DetailRowItem[] = [
    {
      label: 'Platform connected',
      value: `${stats.platformConnected}/${stats.platformTotal}`,
      tone: stats.platformConnected >= stats.platformTotal ? 'ok' : 'warn',
    },
    {
      label: 'Platform health',
      value: `${stats.platformHealthy} working · ${(stats.platformAttention ?? 0)} need attention · ${stats.platformDown} failing`,
      tone:
        stats.platformDown > 0
          ? 'danger'
          : (stats.platformAttention ?? 0) > 0
            ? 'warn'
            : stats.platformHealthy > 0
              ? 'ok'
              : 'muted',
    },
    {
      label: 'Routing rules',
      value: `${stats.routingActive} active · ${stats.routingPaused} paused · ${stats.routingTotal} total`,
      tone: stats.routingActive > 0 ? 'ok' : 'muted',
      wrap: true,
    },
    {
      label: 'Last probe',
      value: stats.lastProbeAt ? consoleDate(stats.lastProbeAt, { time: true }) : 'Never',
      tone: stats.lastProbeAt ? 'info' : 'muted',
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
    <ReadoutPanel title="Integration provenance" freshness={{ at: fetchedAt, isValidating: validating }}>
      <HelpNote className="mb-4">
        Where platform credentials come from and how check health maps to the tiles above.
        If the GitHub repo URL differs from your primary repo, set it in GitHub&apos;s settings (the GitHub tile).
      </HelpNote>
      <div className="grid gap-4 lg:grid-cols-2">
        <ReadoutSection title="Endpoints" icon={<IconGlobe size={14} aria-hidden />}>
          <EndpointCodeRow label="Admin API base" url={RESOLVED_EXTERNAL_API_URL} />
          {githubRepoUrl ? (
            <div className="mt-2">
              <EndpointCodeRow label="GitHub repo" url={githubRepoUrl} />
            </div>
          ) : null}
          <div className="mt-2 rounded-md border border-edge-subtle bg-surface-root/40 px-3 py-2">
            <div className="mb-1 flex items-center gap-1.5 text-3xs font-semibold text-fg-secondary">
              <IconGit size={12} aria-hidden />
              Probe example
            </div>
            <p className="font-mono text-2xs text-fg-secondary break-all">{platformProbeUrl}</p>
          </div>
        </ReadoutSection>
        <ReadoutSection title="Live signals" icon={<IconHealth size={14} aria-hidden />}>
          <DetailRows items={signalRows} dense />
        </ReadoutSection>
      </div>
    </ReadoutPanel>
  )
}
