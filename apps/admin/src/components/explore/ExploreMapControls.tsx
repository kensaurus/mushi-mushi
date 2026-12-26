/**
 * The rows above the Code map's Graph and Layers: how much is drawn, the open folders, the layer
 * and filename filters, and the diff impact. One closed row on a phone.
 */

import { pluralizeWithCount } from '../../lib/format'
import { Btn, DisclosurePanel } from '../ui'
import { ExploreImpactControl } from './ExploreImpactControl'
import { LAYER_COLORS, LAYER_LABELS } from './exploreLayers'
import { LayerMark } from './LayerMark'
import { ActionPill, InlineProof, SignalChip } from '../report-detail/ReportSurface'
import type { ExploreLayer } from './exploreTypes'
import { ExploreOpenFolders } from './ExploreOpenFolders'
import type { DensityMode } from './useExploreGraph'

/** "12 files", or "5 of 12 files" while a filter hides some. */
function shownOf(shown: number, all: number, noun: string): string {
  return shown === all ? pluralizeWithCount(all, noun) : `${shown.toLocaleString()} of ${pluralizeWithCount(all, noun)}`
}

export function ExploreMapControls({
  view,
  narrow,
  projectId,
  hasCode,
  connected,
  loading,
  isValidating,
  density,
  shown,
  layerEntries,
  activeLayerFilter,
  onToggleLayer,
  onClearLayer,
  filenameFilter,
  onFilename,
  folderView,
  onCloseFolder,
  onResetFolders,
  impactActive,
  onImpact,
  onClearImpact,
}: {
  view: 'graph' | 'layers'
  narrow: boolean
  projectId: string
  /** The index is on, or files were sent with `mushi index`: diff impact has something to read. */
  hasCode: boolean
  /** A repo is connected, so there is a last push to read. */
  connected: boolean
  loading: boolean
  isValidating: boolean
  density: DensityMode
  /** How many are drawn, of how many there are. */
  shown: { nodes: number; allNodes: number; edges: number; allEdges: number }
  layerEntries: [ExploreLayer, number][]
  activeLayerFilter: ExploreLayer | null
  onToggleLayer: (layer: ExploreLayer) => void
  onClearLayer: () => void
  filenameFilter: string
  onFilename: (value: string) => void
  folderView: { open: string[] } | null
  onCloseFolder: (dir: string) => void
  onResetFolders: () => void
  impactActive: boolean
  onImpact: (nodeIds: Set<string>) => void
  onClearImpact: () => void
}) {
  /** Something on the map is narrowed: a layer, a filename or diff impact. */
  const mapFiltering = Boolean(activeLayerFilter || filenameFilter || impactActive)
  const layerFilterRow =
    layerEntries.length > 0 && !loading && (
      <div className="flex items-center gap-2 flex-wrap">
        <SignalChip tone="neutral" className="uppercase tracking-wider shrink-0">
          Filter
        </SignalChip>
        {layerEntries.map(([layer, count]) => {
          const active = activeLayerFilter === layer
          return (
            <Btn
              key={layer}
              variant="ghost"
              size="sm"
              onClick={() => onToggleLayer(layer)}
              className={[
                'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs transition-[transform,opacity]',
                active ? 'font-semibold shadow-sm' : 'hover:border-current',
              ].join(' ')}
              style={{
                backgroundColor: active ? `${LAYER_COLORS[layer]}22` : `${LAYER_COLORS[layer]}0d`,
                borderColor: active ? LAYER_COLORS[layer] : `${LAYER_COLORS[layer]}35`,
              }}
              aria-pressed={active}
            >
              <LayerMark layer={layer}>
                <span>{count}</span>
                <span>{LAYER_LABELS[layer]}</span>
              </LayerMark>
            </Btn>
          )
        })}
        {activeLayerFilter && (
          <ActionPill tone="neutral" onClick={onClearLayer} className="rounded-full">
            Clear filter
          </ActionPill>
        )}
        <div className="relative ml-auto">
          <input
            type="text"
            value={filenameFilter}
            onChange={(e) => onFilename(e.target.value)}
            placeholder="Filter by filename…"
            className="text-xs pl-3 pr-6 py-1 rounded-full border border-edge-subtle bg-surface-raised text-fg placeholder:text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 focus-visible:border-brand/40 w-44"
            aria-label="Filter files by name"
          />
          {filenameFilter && (
            <Btn
              variant="ghost"
              size="sm"
              onClick={() => onFilename('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 min-h-0 text-fg-secondary hover:text-fg"
              aria-label="Clear filename filter"
            >
              ×
            </Btn>
          )}
        </div>
      </div>
    )

  // Files / Symbols sits in the Map views row above (round 3: three stacked tab bars); with
  // the tabs hidden it stays here.
  const mapViewToggles =
    loading || isValidating ? (
      <div className="flex items-center gap-2">

        {(loading || isValidating) && (
          <SignalChip tone="info" className="animate-pulse font-normal">
            Loading…
          </SignalChip>
        )}
      </div>
    ) : null
  const mapReadout = (
    <InlineProof className="min-w-0 !shrink truncate tabular-nums border-0 bg-transparent px-0 py-0">
      {shownOf(shown.nodes, shown.allNodes, density === 'symbols' ? 'symbol' : 'file')} · {shownOf(shown.edges, shown.allEdges, 'link')}
    </InlineProof>
  )
  const openFoldersRow = view === 'graph' && folderView && (
    <ExploreOpenFolders
      open={folderView.open}
      onClose={onCloseFolder}
      onReset={onResetFolders}
    />
  )
  const impactControl = projectId && hasCode && (
    <ExploreImpactControl
      connected={connected}
      projectId={projectId}
      active={impactActive}
      onImpact={onImpact}
      onClear={onClearImpact}
    />
  )

  return narrow ? (
    // Phones: one row. The readout, open folders, two rows of layer chips, the filename box and
    // Diff impact pushed the canvas below the fold at 390 px (before-shots 2026-12-02). The row
    // opens by itself while something narrows the map, so a filter is never hidden.
    <div className="space-y-2" data-testid="explore-map-controls-compact">
      {mapViewToggles}
      <DisclosurePanel
        title="Filters"
        defaultOpen={mapFiltering}
        trailing={
          <>
            {mapReadout}
            {mapFiltering && <SignalChip tone="brand">on</SignalChip>}
          </>
        }
      >
        <div className="space-y-2">
          {openFoldersRow}
          {layerFilterRow}
          {impactControl}
        </div>
      </DisclosurePanel>
    </div>
  ) : (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        {mapViewToggles ?? openFoldersRow ?? <span />}
        {mapReadout}
      </div>
      {mapViewToggles ? openFoldersRow : null}
      {layerFilterRow}
      {impactControl && (
        <DisclosurePanel
          title="Diff impact"
          defaultOpen={impactActive}
          trailing={impactActive ? <SignalChip tone="brand">on</SignalChip> : undefined}
        >
          {impactControl}
        </DisclosurePanel>
      )}
    </div>
  )
}
