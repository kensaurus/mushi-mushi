/** Code map at a glance: how many files are read, and how many of them are UI, backend and searchable. */

import { usePageCopy } from '../../lib/copy'
import { SnapshotSectionHint, StatCard, StatGrid } from '../ui'
import { codeFilesCount, layerTileText } from '../../lib/exploreCounts'
import type { ExploreStats } from './ExploreStatsTypes'
import { backendLayerDetail, backendLayerTooltip, embeddingsDetail, embeddingsTooltip, indexedFilesDetail, indexedFilesTooltip, uiLayerDetail, uiLayerTooltip } from '../../lib/statTooltips/explore'
import { exploreLinks } from '../../lib/statCardLinks'

export function ExploreGlance({ stats, hint }: { stats: ExploreStats; hint: string }) {
  const copy = usePageCopy('/explore')
  // The layers are classified from the whole-file rows; when the Files tile counts the swept files, they say so.
  const codeFiles = codeFilesCount(stats)
  const layerOpts = codeFiles.measured ? { codeFiles: codeFiles.value } : {}
  const uiTile = layerTileText(stats.layers?.ui, stats.indexedFiles, uiLayerDetail(), layerOpts)
  const backendTile = layerTileText(stats.layers?.backend, stats.indexedFiles, backendLayerDetail(), layerOpts)

  // One level of box: the four tiles under a plain heading, not tiles in a card; no second time
  // beside the status's "indexed 14 hours ago" (round 3).
  return (
    <section aria-label="Code map at a glance" data-testid="explore-snapshot">
      <h2 className="mb-1.5 text-xs font-semibold text-fg">{copy?.sections?.snapshot ?? 'At a glance'}</h2>
      <SnapshotSectionHint text={hint} />
      <StatGrid minCol="10.5rem">
        <StatCard
          label={copy?.statLabels?.files ?? 'Files'}
          value={codeFilesCount(stats).value}
          accent={codeFilesCount(stats).value > 0 ? 'text-fg' : undefined}
          tooltip={indexedFilesTooltip(stats)}
          detail={indexedFilesDetail(stats)}
          to={exploreLinks.files}
        />
        {/* A layer of 0 says whether the index was read (none found) or not built (not checked). */}
        <StatCard
          label={copy?.statLabels?.uiLayer ?? 'UI layer'}
          value={uiTile.value}
          accent={uiTile.hasCount ? 'text-fg' : 'text-fg-muted'}
          tooltip={uiLayerTooltip(stats)}
          detail={uiTile.detail}
          to={exploreLinks.uiLayer}
        />
        <StatCard
          label={copy?.statLabels?.backend ?? 'Backend'}
          value={backendTile.value}
          accent={backendTile.hasCount ? 'text-fg' : 'text-fg-muted'}
          tooltip={backendLayerTooltip(stats)}
          detail={backendTile.detail}
          to={exploreLinks.backend}
        />
        <StatCard
          label={copy?.statLabels?.embedded ?? 'Embedded'}
          value={stats.withEmbeddings}
          accent={stats.withEmbeddings > 0 ? 'text-ok' : 'text-warn'}
          tooltip={embeddingsTooltip(stats)}
          detail={embeddingsDetail()}
          to={exploreLinks.embedded}
        />
      </StatGrid>
    </section>
  )
}
