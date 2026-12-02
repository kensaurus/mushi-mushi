/**
 * Horizontal Sankey-style layer view for the /explore page.
 * Groups files into architectural-layer columns (UI → Library →
 * Backend → Tests → Config → Other) with SVG bezier curves for
 * import edges. Each column shows a proportional fill bar and left-
 * accent on selected/highlighted items.
 */

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LAYER_COLORS, LAYER_LABELS, LAYER_ORDER, detectLayer } from './exploreLayers'
import type { ExploreEdge, ExploreLayer, ExploreNode } from './exploreTypes'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { InlineProof, SignalChip } from '../report-detail/ReportSurface'
import { useEdgeFade } from '../../lib/useEdgeFade'
import { useMediaQuery } from '../../lib/useMediaQuery'

interface NodeRect {
  id: string
  cx: number
  cy: number
  right: number
  left: number
}

interface Props {
  nodes: ExploreNode[]
  edges: ExploreEdge[]
  selectedId: string | null
  highlightIds: Set<string>
  onSelect: (node: ExploreNode) => void
  onClear: () => void
}

function fileExt(path: string): string {
  const m = path.match(/\.([a-z0-9]+)$/i)
  return m ? m[1].toLowerCase() : ''
}

function approxLineCount(node: ExploreNode): number | null {
  const { line_start, line_end } = node.metadata
  if (line_start != null && line_end != null) return line_end - line_start + 1
  return null
}

const LAYER_PREVIEW = 12

/**
 * Narrowest the side-by-side row may get: every lane at its 8.5rem floor, the
 * 1.25rem gaps between them and the 1rem padding each side. Six lanes = 948 px,
 * which fits the ~980 px a 1280 window leaves beside the sidebar.
 * @internal Exported for tests.
 */
export function laneRowMinWidth(lanes: number): string {
  return `${lanes * 8.5 + Math.max(lanes - 1, 0) * 1.25 + 2}rem`
}

export function ExploreLayerLane({ nodes, edges, selectedId, highlightIds, onSelect, onClear }: Props) {
  const innerRef = useRef<HTMLDivElement | null>(null)
  const nodeRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const [rects, setRects] = useState<Map<string, NodeRect>>(new Map())
  const [innerSize, setInnerSize] = useState({ w: 0, h: 0 })
  // Layers opened as an 850-file wall (15,000 px). Each column shows its most
  // imported files first, capped, with "Show all" per layer.
  const [expanded, setExpanded] = useState<Set<ExploreLayer>>(new Set())

  const columns = useMemo(() => {
    const grouped = new Map<ExploreLayer, ExploreNode[]>()
    for (const n of nodes) {
      const layer = (n.metadata.layer as ExploreLayer) ?? detectLayer(n.metadata.file_path)
      const existing = grouped.get(layer) ?? []
      existing.push(n)
      grouped.set(layer, existing)
    }

    const degree = new Map<string, number>()
    for (const e of edges) {
      degree.set(e.source_node_id, (degree.get(e.source_node_id) ?? 0) + e.weight)
      degree.set(e.target_node_id, (degree.get(e.target_node_id) ?? 0) + e.weight)
    }

    return LAYER_ORDER.filter((l) => grouped.has(l)).map((l) => {
      const colNodes = grouped.get(l)!
      const top = colNodes.reduce<ExploreNode | null>((best, n) => {
        const dn = degree.get(n.id) ?? 0
        const db = best ? degree.get(best.id) ?? 0 : -1
        return dn > db ? n : best
      }, null)
      const ranked = [...colNodes].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
      return { layer: l, label: LAYER_LABELS[l], color: LAYER_COLORS[l], nodes: ranked, topNode: top }
    })
  }, [nodes, edges])

  const maxColSize = useMemo(() => Math.max(...columns.map((c) => c.nodes.length), 1), [columns])
  // Lanes that still don't fit (640–1000 px) fade at the right edge until scrolled to the end:
  // at 1280 the Config lane was cut off with no sign the strip scrolls (before-shots 2026-12-02).
  const fade = useEdgeFade<HTMLDivElement>(columns.length)
  // The row is as wide as its lanes' floors, not their content: a truncated hub name is
  // nowrap, so a min-content row grew every lane to ~180 px and pushed Other off at 1280.
  const sideBySide = useMediaQuery('(min-width: 640px)')

  useLayoutEffect(() => {
    const measure = () => {
      const inner = innerRef.current
      if (!inner) return
      const iRect = inner.getBoundingClientRect()
      setInnerSize({ w: iRect.width, h: iRect.height })
      const next = new Map<string, NodeRect>()
      for (const [id, el] of nodeRefs.current.entries()) {
        const r = el.getBoundingClientRect()
        next.set(id, {
          id,
          cx: r.left + r.width / 2 - iRect.left,
          cy: r.top + r.height / 2 - iRect.top,
          right: r.right - iRect.left,
          left: r.left - iRect.left,
        })
      }
      setRects(next)
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (innerRef.current) ro.observe(innerRef.current)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [columns, nodes, expanded])

  const links = useMemo(() => {
    return edges.map((e) => {
      const a = rects.get(e.source_node_id)
      const b = rects.get(e.target_node_id)
      if (!a || !b) return null
      const x1 = a.right
      const y1 = a.cy
      const x2 = b.left
      const y2 = b.cy
      const mid = (x1 + x2) / 2
      const path = `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`
      const isActive = highlightIds.has(e.source_node_id) || highlightIds.has(e.target_node_id)
      const dimmed = highlightIds.size > 0 && !isActive
      return { id: e.id, path, dimmed, active: isActive }
    }).filter((l): l is NonNullable<typeof l> => l !== null)
  }, [edges, rects, highlightIds])

  if (columns.length === 0) {
    return (
      <div className="py-8">
        <EmptySectionMessage text="No files indexed yet — run codebase indexing from Settings to populate the graph." />
      </div>
    )
  }

  return (
    <div
      ref={fade.ref}
      className={`relative border border-edge rounded-md bg-surface-root overflow-auto ${fade.className}`}
      data-scroll-more={fade.more ? 'true' : undefined}
      style={{ minHeight: 380 }}
      role="region"
      aria-label={`Layer breakdown with ${nodes.length} files across ${columns.length} architectural layers.`}
    >
      {/* A phone stacks the lanes, one under the other: side by side they scrolled and only UI showed
          at 390 (round 3). From sm up the lanes sit in a row with their import edges. */}
      <div
        ref={innerRef}
        // mushi-mushi-allowlist: canvas minimum height (380 px) shared with the container style above
        className="relative flex flex-col gap-5 px-3 py-4 sm:flex-row sm:items-stretch sm:gap-5 sm:px-4 sm:py-5 min-h-[380px] w-full"
        style={sideBySide ? { minWidth: laneRowMinWidth(columns.length) } : undefined}
        onClick={(e) => { if (e.target === e.currentTarget) onClear() }}
      >
        {/* SVG overlay for bezier import edges */}
        {innerSize.w > 0 && (
          <svg
            className="absolute inset-0 pointer-events-none hidden sm:block"
            width={innerSize.w}
            height={innerSize.h}
            style={{ zIndex: 0 }}
            aria-hidden="true"
          >
            {/* Arrows marker */}
            <defs>
              <marker id="edge-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0.5 L5,3 L0,5.5" fill="none" stroke="oklch(0.50 0 0)" strokeWidth="0.8" />
              </marker>
            </defs>
            {links.map((l) => (
              <path
                key={l.id}
                d={l.path}
                stroke="oklch(0.50 0 0)"
                strokeOpacity={l.dimmed ? 0.06 : l.active ? 0.55 : 0.22}
                strokeWidth={l.active ? 1.5 : 1}
                fill="none"
                markerEnd="url(#edge-arrow)"
              />
            ))}
          </svg>
        )}

        {columns.map((col) => {
          const pct = Math.round((col.nodes.length / maxColSize) * 100)
          return (
            // mushi-mushi-allowlist: lanes share the row on a wide screen (8.5–13rem each), full width when stacked
            <div key={col.layer} data-testid="explore-layer-lane" className="flex flex-col gap-2.5 min-w-0 w-full sm:w-auto sm:flex-1 sm:basis-0 sm:min-w-[8.5rem] sm:max-w-[13rem]" style={{ zIndex: 1 }}>
              {/* Column header */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: col.color }}
                    aria-hidden="true"
                  />
                  <span className="text-2xs font-semibold" style={{ color: col.color }}>{col.label}</span>
                  <SignalChip tone="neutral" className="ml-auto font-mono">
                    {col.nodes.length}
                  </SignalChip>
                </div>
                {/* Proportional fill bar */}
                <div className="h-1 rounded-full bg-surface-overlay overflow-hidden">
                  <div
                    className="h-full rounded-full transition-[transform,opacity]"
                    style={{ width: `${pct}%`, backgroundColor: col.color, opacity: 0.6 }}
                  />
                </div>
                {col.topNode && col.nodes.length > 1 && (
                  <span title={`Most-imported: ${col.topNode.label}`}>
                    <InlineProof className="truncate">
                      hub: <span className="text-fg-secondary font-mono">{col.topNode.label}</span>
                    </InlineProof>
                  </span>
                )}
              </div>

              {/* Node cards: the most imported first; a selected or highlighted file always shows. */}
              <div className="flex flex-col gap-1.5">
                {(expanded.has(col.layer)
                  ? col.nodes
                  : col.nodes.filter((n, i) => i < LAYER_PREVIEW || n.id === selectedId || highlightIds.has(n.id))
                ).map((node) => {
                  const isSelected = selectedId === node.id
                  const isHighlighted = highlightIds.size > 0 && highlightIds.has(node.id)
                  const isDimmed = highlightIds.size > 0 && !highlightIds.has(node.id)
                  const ext = fileExt(node.metadata.file_path)
                  const lines = approxLineCount(node)
                  return (
                    <button
                      key={node.id}
                      type="button"
                      ref={(el) => {
                        if (el) nodeRefs.current.set(node.id, el)
                        else nodeRefs.current.delete(node.id)
                      }}
                      onClick={() => onSelect(node)}
                      title={node.metadata.file_path}
                      style={{
                        borderLeftColor: isSelected || isHighlighted ? col.color : 'transparent',
                        borderLeftWidth: 3,
                      }}
                      className={[
                        'text-left px-2.5 py-1.5 rounded-r-md border border-l-0 border-edge-subtle/50 text-2xs',
                        'transition-[transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1',
                        isSelected
                          ? 'bg-surface-overlay border-edge/60 text-fg font-medium shadow-sm'
                          : isHighlighted
                          ? 'bg-surface-overlay border-edge/50 text-fg'
                          : isDimmed
                          ? 'bg-surface-root text-fg-faint opacity-30'
                          : 'bg-surface-raised text-fg-secondary hover:bg-surface-overlay hover:text-fg hover:border-edge/60',
                      ].join(' ')}
                      aria-pressed={isSelected}
                    >
                      {/* File names wrap (at any character: they have no spaces) instead of
                          being cut mid-word ("account-format.test.m…"). */}
                      <div className="font-mono leading-tight flex items-start gap-1">
                        <span className="min-w-0 flex-1 wrap-anywhere">{node.label}</span>
                        {/* The extension chip only when the name does not already end with it ("main.tsx" + ".tsx", round 3). */}
                        {ext && !node.label.toLowerCase().endsWith(`.${ext.toLowerCase()}`) && (
                          <span className="text-3xs text-fg-faint shrink-0">.{ext}</span>
                        )}
                      </div>
                      {lines != null && (
                        <div className="text-3xs text-fg-faint mt-0.5">{lines} lines</div>
                      )}
                    </button>
                  )
                })}
                {col.nodes.length > LAYER_PREVIEW && (
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => {
                      const next = new Set(prev)
                      if (next.has(col.layer)) next.delete(col.layer)
                      else next.add(col.layer)
                      return next
                    })}
                    className="self-start px-1 text-2xs text-fg-muted underline hover:text-fg"
                  >
                    {expanded.has(col.layer) ? 'Show fewer' : `Show all ${col.nodes.length}`}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
