/**
 * FILE: apps/admin/src/components/journeys/JourneyCanvas.tsx
 * PURPOSE: The Journey optimizer's flow map (React Flow + dagre, see
 *          journeyLayout.ts). Each card is a page with its visits and exit
 *          rate, coloured by its worst finding; each arrow is people moving
 *          between pages, thicker for more moves, dashed when no link on
 *          the page leads there. Clicking a card selects the page so the
 *          page beside the map can show its findings.
 *
 *          Page names and move counts are text-sm and the map never zooms
 *          below 100%, so they stay at 14px. Real moves follow dagre's
 *          polyline. A link nobody used draws only while its page is selected. A map
 *          bigger than its frame says which way to drag for the rest.
 *
 *          2026-12-04 (quality review of AI-made fixes, ADR 0102): at a fixed 100%
 *          a wide map showed two cards and thick lines running off the frame to
 *          pages nobody could see, with no way to see the whole map. "Whole map"
 *          now fits every page in the frame (smaller type, on request only), and
 *          "Readable size" goes back to 100% on the start page.
 */

import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { BaseEdge, EdgeLabelRenderer, Handle, Panel, Position, ReactFlow, ReactFlowProvider, getSmoothStepPath, useReactFlow, type EdgeProps, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { FlowCanvasBackground } from '../flow-primitives/FlowCanvasBackground'
import { TONE_HEX } from '../flow-primitives/flowTokens'
import { readVizToken } from '../../lib/vizTokens'
import { KIND_LABEL, percent, type JourneyFinding, type JourneyMap } from '../../lib/journeys'
import { buildJourneyLayout, journeyEdgePath, journeyFrameFit, journeyRoute, showJourneyEdge, JOURNEY_FIT_MAX_ZOOM, JOURNEY_FRAME_PAD, JOURNEY_LABEL_CLASS, JOURNEY_MIN_ZOOM, type JourneyEdgeData, type JourneyNodeData } from './journeyLayout'
import { Badge, Btn } from '../ui'

const HANDLE_CLS = '!h-1.5 !w-1.5 !min-h-0 !min-w-0 !border-0 !bg-transparent'
// Opens at 100% on the start page. A wide map pans; it does not shrink the type.
const DEFAULT_VIEWPORT = { x: 16, y: 16, zoom: JOURNEY_MIN_ZOOM }
const PRO_OPTIONS = { hideAttribution: true }
/** "Whole map" (or a pinch) may shrink this far; the map still opens at 100%, so the default stays readable. */
const OVERVIEW_MIN_ZOOM = 0.25

interface Selection {
  selected: string | null
  onSelect: (path: string | null) => void
  /** False when "Count visits" is off and none are in the window: a page then shows no visit count, never a 0. */
  counted: boolean
}
const SelectionContext = createContext<Selection | null>(null)

const SEVERITY_BORDER = {
  high: 'border-danger/70',
  medium: 'border-warn/70',
  low: 'border-edge',
} as const

function PageNodeInner({ data }: NodeProps) {
  const { node, severity, isRoot, share } = data as JourneyNodeData
  const sel = useContext(SelectionContext)
  const selected = sel?.selected === node.path
  const border = selected ? 'border-brand ring-2 ring-brand/40' : severity ? SEVERITY_BORDER[severity] : 'border-edge hover:border-brand/40'
  const issue = node.issues[0]
  return (
    <div className="relative h-full w-full">
      <Handle type="target" position={Position.Left} className={HANDLE_CLS} isConnectable={false} />
      <button
        type="button"
        onClick={() => sel?.onSelect(selected ? null : node.path)}
        aria-pressed={selected}
        // No aria-label: the name is what the node shows (path, visits, leave rate, clicks, finding).
        // A shorter label left out words on screen, which axe's label-in-name rule fails (live check of
        // 0.1.835). The {' '} between parts keep them separate words in that name.
        title={node.path}
        className={`nodrag nopan flex h-full w-full flex-col justify-between overflow-hidden rounded-md border bg-surface-raised px-2.5 py-1.5 text-left shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${border}`}
      >
        {/* Share of all views as a thin bar along the top. */}
        <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-brand/70" style={{ width: `${Math.max(2, Math.round(share * 100))}%` }} />
        <span className="flex min-w-0 items-center gap-1">
          {isRoot && <Badge tone="brand" className="shrink-0">START</Badge>}{' '}
          {node.broken && <Badge tone="danger" className="shrink-0">BROKEN</Badge>}{' '}
          <span className={`min-w-0 truncate text-fg ${JOURNEY_LABEL_CLASS}`}>{node.path}</span>
        </span>{' '}
        <span className="flex items-center gap-2 text-xs leading-tight text-fg-muted">
          {sel?.counted !== false && <span>{node.visits} {node.visits === 1 ? 'visit' : 'visits'}</span>}{' '}
          {node.exitRate != null && <span>{percent(node.exitRate)} leave</span>}{' '}
          {node.depth != null && node.depth > 0 && <span>{node.depth} clicks</span>}
        </span>{' '}
        <span className="min-w-0 truncate text-xs leading-tight">
          {issue ? (
            <span className={severity === 'high' ? 'text-danger' : severity === 'medium' ? 'text-warn' : 'text-fg-faint'}>
              {KIND_LABEL[issue]}
              {node.issues.length > 1 ? ` +${node.issues.length - 1}` : ''}
            </span>
          ) : (
            <span className="text-fg-faint">{node.inScan ? `${node.inbound ?? 0} links in · ${node.outbound ?? 0} out` : 'seen in visits'}</span>
          )}
        </span>
      </button>
      <Handle type="source" position={Position.Right} className={HANDLE_CLS} isConnectable={false} />
    </div>
  )
}

function JourneyEdgeInner({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const d = data as JourneyEdgeData
  const sel = useContext(SelectionContext)
  const [from, to] = id.split('->')
  const focused = sel?.selected != null && (sel.selected === from || sel.selected === to)
  if (!showJourneyEdge(d, sel?.selected ?? null, from, to)) return null
  const route = d.points && d.points.length > 0 ? journeyRoute(d.points, { x: sourceX, y: sourceY }, { x: targetX, y: targetY }) : null
  // A route with no gutter point would be a straight cut through the cards. Step around them instead.
  const routed = route && route.length > 2 ? journeyEdgePath(route) : null
  const [fallbackPath, fallbackX, fallbackY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 8, offset: 28 })
  const path = routed?.path || fallbackPath
  const labelX = routed?.labelX ?? fallbackX
  const labelY = routed?.labelY ?? fallbackY
  const dimmed = sel?.selected != null && !focused
  const used = d.moves > 0
  const color = d.onIssue ? TONE_HEX.warn : used ? readVizToken('viz-flow-info') : readVizToken('viz-graph-muted')
  return (
    <>
      <BaseEdge
        path={path}
        style={{
          stroke: color,
          strokeWidth: d.width,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
          opacity: dimmed ? 0.12 : used ? 0.75 : d.tree ? 0.55 : 0.35,
          strokeDasharray: used && d.hasScan && !d.linked ? '6 4' : !used && !d.tree ? '2 4' : undefined,
        }}
      />
      {used && !dimmed && (
        <EdgeLabelRenderer>
          <span
            className={`pointer-events-none absolute rounded-sm border border-edge-subtle bg-surface-raised px-1.5 py-px text-fg-secondary ${JOURNEY_LABEL_CLASS}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {d.moves}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

type Overflow = { wider: boolean; taller: boolean }

/** Fits a short map. A wide one stays at 100%, pinned to the start page, and pans; `onOverflow` says which way more lies. */
function JourneyViewport({ width, height, frame, onOverflow }: { width: number; height: number; frame: RefObject<HTMLDivElement | null>; onOverflow: (o: Overflow) => void }) {
  const rf = useReactFlow()
  useEffect(() => {
    const place = () => {
      const box = { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 }
      const f = journeyFrameFit(box, { width, height })
      if (f.fit) void rf.fitView({ padding: 0.08, minZoom: JOURNEY_MIN_ZOOM, maxZoom: JOURNEY_FIT_MAX_ZOOM, duration: 0 })
      else void rf.setViewport({ x: JOURNEY_FRAME_PAD, y: JOURNEY_FRAME_PAD, zoom: JOURNEY_MIN_ZOOM })
      onOverflow({ wider: f.wider, taller: f.taller })
    }
    place()
    // The column narrows with the window or the findings panel.
    if (typeof ResizeObserver === 'undefined' || !frame.current) return
    const ro = new ResizeObserver(place)
    ro.observe(frame.current)
    return () => ro.disconnect()
  }, [rf, frame, width, height, onOverflow])
  return null
}

/** "Whole map" and "Readable size" for a map bigger than its frame. */
function JourneyZoomSwitch({ overview, onChange }: { overview: boolean; onChange: (overview: boolean) => void }) {
  const rf = useReactFlow()
  const toggle = () => {
    if (overview) void rf.setViewport({ x: JOURNEY_FRAME_PAD, y: JOURNEY_FRAME_PAD, zoom: JOURNEY_MIN_ZOOM }, { duration: 200 })
    else void rf.fitView({ padding: 0.06, minZoom: OVERVIEW_MIN_ZOOM, maxZoom: JOURNEY_MIN_ZOOM, duration: 200 })
    onChange(!overview)
  }
  return (
    <Btn kind="open" glyph="none" size="sm" variant="ghost" className="bg-surface-raised/90" onClick={toggle} aria-pressed={overview} data-testid="journey-zoom-switch">
      {overview ? 'Readable size' : 'Whole map'}
    </Btn>
  )
}

const NODE_TYPES = { 'journey-page': memo(PageNodeInner) }
const EDGE_TYPES = { journey: memo(JourneyEdgeInner) }

interface Props {
  map: JourneyMap
  hasScan: boolean
  findings: JourneyFinding[]
  selected: string | null
  onSelect: (path: string | null) => void
  counted?: boolean
}

export function JourneyCanvas({ map, hasScan, findings, selected, onSelect, counted = true }: Props) {
  const layout = useMemo(() => buildJourneyLayout(map, hasScan, findings), [map, hasScan, findings])
  const selection = useMemo(() => ({ selected, onSelect, counted }), [selected, onSelect, counted])
  const frame = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState<Overflow>({ wider: false, taller: false })
  const [overview, setOverview] = useState(false)
  const onOverflow = useMemo(() => (o: Overflow) => setOverflow((p) => (p.wider === o.wider && p.taller === o.taller ? p : o)), [])
  // At 100% zoom the frame shows the whole layout until 640px, then the rest pans.
  const height = Math.min(640, Math.max(280, layout.height + 40))
  return (
    <SelectionContext.Provider value={selection}>
      <div ref={frame} className="w-full overflow-hidden rounded-md border border-edge-subtle bg-surface" style={{ height }} data-testid="journey-canvas">
        <ReactFlowProvider>
          <ReactFlow
            nodes={layout.nodes}
            edges={layout.edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            defaultViewport={DEFAULT_VIEWPORT}
            proOptions={PRO_OPTIONS}
            nodesDraggable={false}
            nodesConnectable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            panOnDrag
            panOnScroll={false}
            zoomOnScroll={false}
            zoomOnPinch
            zoomOnDoubleClick={false}
            minZoom={OVERVIEW_MIN_ZOOM}
            maxZoom={1.6}
            onPaneClick={() => onSelect(null)}
          >
            <JourneyViewport width={layout.width} height={layout.height} frame={frame} onOverflow={onOverflow} />
            <FlowCanvasBackground />
            {layout.mode === 'sitemap' && (
              // mushi-mushi-allowlist: on a phone the hint wraps beside the "Whole map" button (9rem) instead of running under it
              <Panel position="top-left" className="max-sm:max-w-[calc(100%-9rem)]">
                <span className="block rounded-sm bg-surface-raised/90 px-1.5 py-px text-2xs text-fg-muted">
                  Site hierarchy from the scan.{counted ? ' Real paths appear once visits are recorded.' : ''}
                </span>
              </Panel>
            )}
            {(overflow.wider || overflow.taller || overview) && (
              <Panel position="top-right">
                <JourneyZoomSwitch overview={overview} onChange={setOverview} />
              </Panel>
            )}
            {(overflow.wider || overflow.taller) && !overview && (
              <Panel position="bottom-right">
                <span className="rounded-sm bg-surface-raised/90 px-1.5 py-px text-2xs text-fg-muted" data-testid="journey-pan-hint">
                  Drag the map to see more {overflow.wider ? 'to the right' : 'below'}
                </span>
              </Panel>
            )}
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </SelectionContext.Provider>
  )
}
