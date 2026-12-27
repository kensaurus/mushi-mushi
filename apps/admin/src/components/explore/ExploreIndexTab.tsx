/** Code map, Index: what the indexer read, its last error, and the folders it is limited to. */

import type { ReactNode } from 'react'
import { Btn, Card, DetailRows, type DetailRowItem } from '../ui'
import { ExploreIndexScopePanel } from './ExploreIndexScopePanel'
import { ExploreWorkspaceReadout } from './ExploreWorkspaceReadout'
import { codeFilesCount } from '../../lib/exploreCounts'
import { codeIndexUseOf, codeIsRead, type CodeIndexUse } from '../../lib/codebaseCoverage'
import { ContainedBlock } from '../report-detail/ReportSurface'
import type { ExploreStats } from './ExploreStatsTypes'

/** Whether Ask and the diagnoses read the stored code, and where it came from. */
const CODE_IS_READ: Record<CodeIndexUse, string> = {
  repo: 'Yes, from the repo',
  upload: 'Yes, sent with mushi index',
  off: 'No, indexing is switched off',
  none: 'No, nothing is indexed',
  unknown: 'Could not check',
}

function buildIndexRows(stats: ExploreStats): DetailRowItem[] {
  const use = codeIndexUseOf(stats.codeIndexUse, stats.codebaseIndexEnabled)
  return [
    {
      label: 'Repo',
      value: stats.repoUrl ?? '—',
      mono: true,
      tone: stats.repoUrl ? 'info' : 'warn',
      copyable: !!stats.repoUrl,
    },
    {
      label: 'Code is read',
      value: CODE_IS_READ[use],
      tone: codeIsRead(use) ? 'ok' : 'warn',
    },
    {
      label: 'Webhook secret',
      value: stats.hasWebhookSecret ? 'Configured' : 'Missing',
      tone: stats.hasWebhookSecret ? 'ok' : 'warn',
    },
    {
      label: 'Indexed files',
      value: codeFilesCount(stats).value.toLocaleString(),
      mono: true,
      tone: codeFilesCount(stats).value > 0 ? 'ok' : 'warn',
    },
    {
      label: 'Symbols',
      value: stats.symbolCount.toLocaleString(),
      mono: true,
      hint: 'Symbol rows when density = Symbols on Graph tab.',
    },
    {
      label: 'Embedded chunks',
      value: stats.withEmbeddings.toLocaleString(),
      mono: true,
      tone: stats.withEmbeddings > 0 ? 'ok' : 'warn',
      hint: 'Search chunks with vectors (whole files and symbols), so it can exceed Files.',
    },
    {
      label: 'Last indexed',
      value: stats.lastIndexedAt ?? '—',
      mono: true,
    },
    {
      label: 'Last attempt',
      value: stats.lastIndexAttemptAt ?? '—',
      mono: true,
    },
    ...(stats.lastIndexError
      ? [
          {
            label: 'Last error',
            value: stats.lastIndexError,
            tone: 'danger' as const,
            wrap: true,
          },
        ]
      : []),
  ]
}

export function ExploreIndexTab({
  projectId,
  stats,
  mayChange,
  scope,
  onScopeChange,
  onRetry,
  retrying,
  retryLine,
  onRefresh,
  refreshing,
  onOpenGraph,
}: {
  projectId: string
  stats: ExploreStats
  mayChange: boolean
  /** The saved index scope, reported by the scope panel so the readout above it shows the same. */
  scope: string[] | null
  onScopeChange: (scope: string[] | null) => void
  onRetry: () => void
  retrying: boolean
  /** How the read started here is going, or ended. */
  retryLine: ReactNode
  onRefresh: () => void
  refreshing: boolean
  onOpenGraph: () => void
}) {
  return (
    <div className="space-y-4">
      <ExploreWorkspaceReadout projectId={projectId} scopePaths={scope} />
      <ExploreIndexScopePanel projectId={projectId} mayChange={mayChange} onScopeChange={onScopeChange} onRebuilt={onRefresh} />
      <Card className="p-4 space-y-3">
        <p className="text-sm font-medium text-fg">Indexer debug</p>
        <ContainedBlock tone="muted">
          <p className="text-xs text-fg-muted">
            Live state from <code className="font-mono">project_repos</code> and{' '}
            <code className="font-mono">project_codebase_files</code>. Use this when the banner
            shows ERROR or INDEXING.
          </p>
        </ContainedBlock>
        <DetailRows items={buildIndexRows(stats)} />
      </Card>
      <div className="flex flex-wrap gap-2">
        {mayChange && stats.lastIndexError && (
          <Btn kind="run" glyph="refresh" size="sm" onClick={onRetry} loading={retrying}>
            Retry indexing now
          </Btn>
        )}
        <Btn kind="open" to="/settings" size="sm" variant="ghost">
          Open indexing settings
        </Btn>
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing}>
          Re-fetch stats
        </Btn>
        {stats.indexedFiles > 0 && (
          <Btn kind="open" size="sm" variant="ghost" onClick={onOpenGraph}>
            Open Graph
          </Btn>
        )}
      </div>
      {/* Outside the button's condition: the button goes once the error is gone, the answer stays. */}
      {retryLine}
    </div>
  )
}
