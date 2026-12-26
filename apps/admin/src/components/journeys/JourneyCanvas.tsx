/**
 * FILE: apps/admin/src/components/journeys/JourneyCanvas.tsx
 * PURPOSE: The Journey optimizer's flow map (journeyLayout.ts): every page as a card with its
 *          visits, how many end there and its worst problem (said in a sentence on hover, focus and pick), on a line from the page most people came
 *          from. It fits its frame whole at any width, at full type size: nothing to drag or zoom.
 *          On a narrow screen the same cards are an indented list. Picking a page lists where
 *          people come from and go next, all of it, and filters the problems below.
 */

import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, Tooltip } from '../ui'
import { KIND_LABEL, KIND_SENTENCE, percent, type JourneyFinding, type JourneyMap } from '../../lib/journeys'
import { buildJourneyTree, MAP_CARD, type JourneyTree, type MapPage } from './journeyLayout'

interface Props {
  map: JourneyMap
  mode: JourneyTree['mode']
  hasScan: boolean
  findings: JourneyFinding[]
  selected: string | null
  onSelect: (path: string | null) => void
  /** False when "Count visits" is off and none are in the window: a page then shows no visit count, never a 0. */
  counted?: boolean
}

export function JourneyCanvas({ map, mode, hasScan, findings, selected, onSelect, counted = true }: Props) {
  const tree = useMemo(() => buildJourneyTree(map, mode, findings), [map, mode, findings])
  const picked = selected ? map.nodes.find((n) => n.path === selected) : undefined
  return (
    <div className="@container/map flex flex-col gap-3">
      <div className="relative @3xl/map:h-(--map-height)" style={{ '--map-height': `${tree.height}px` } as CSSProperties} data-testid="journey-canvas">
        <svg aria-hidden="true" className="absolute inset-0 hidden h-full w-full text-viz-flow-info @3xl/map:block" viewBox={`0 0 100 ${tree.height}`} preserveAspectRatio="none">
          {tree.lines.map((l) => {
            const on = selected == null || l.id.startsWith(`${selected}>`) || l.id.endsWith(`>${selected}`)
            return <path key={l.id} d={l.path} fill="none" stroke="currentColor" strokeWidth={l.width} strokeDasharray={l.dashed ? '6 4' : undefined} opacity={on ? 0.75 : 0.2} vectorEffect="non-scaling-stroke" />
          })}
        </svg>
        <ul className="flex flex-col gap-1.5 @3xl/map:contents" aria-label={mode === 'flow' ? 'Pages, each under the page most people came from' : 'Pages of the site'}>
          {tree.pages.map((p) => (
            <PageCard key={p.node.path} page={p} selected={selected === p.node.path} onSelect={onSelect} counted={counted} />
          ))}
        </ul>
      </div>
      {tree.rest.length > 0 && (
        <details className="text-sm text-fg-secondary">
          <summary className="min-h-11 cursor-pointer rounded-sm py-2.5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 sm:min-h-8 sm:py-1.5">
            {tree.rest.length} more {tree.rest.length === 1 ? 'page' : 'pages'} not on the map
          </summary>
          <ul className="flex flex-wrap gap-2 pt-1">
            {tree.rest.map((n) => (
              <li key={n.path}>
                <button type="button" aria-pressed={selected === n.path} onClick={() => onSelect(selected === n.path ? null : n.path)} className="min-h-11 rounded-sm border border-edge px-2 text-sm text-fg hover:bg-surface-overlay aria-pressed:border-accent-edge aria-pressed:bg-accent-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 sm:min-h-8">
                  <code>{n.path}</code>
                  {counted && ` ${n.visits}`}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {picked ? (
        <PickedPage map={map} path={picked.path} hasScan={hasScan} counted={counted} onClear={() => onSelect(null)} />
      ) : (
        <p className="text-sm text-fg-secondary" data-testid="journey-map-hint">
          {mode === 'flow' ? 'The number on a line is how many times people took it. Pick a page to see every way in and out, and its problems.' : 'The site as the scan found it. Pick a page to see its links and problems.'}
          {tree.lines.some((l) => l.dashed) ? ' A dashed line: the page has no link there.' : ''}
        </p>
      )}
    </div>
  )
}

function PageCard({ page: p, selected, onSelect, counted }: { page: MapPage; selected: boolean; onSelect: (path: string | null) => void; counted: boolean }) {
  const { node, severity } = p
  const issue = node.issues[0]
  const tone = severity === 'high' ? 'danger' : severity === 'medium' ? 'warn' : null
  const facts = [counted ? `${node.visits} ${node.visits === 1 ? 'visit' : 'visits'}` : null, node.exitRate != null ? `${percent(node.exitRate)} end here` : null].filter(Boolean).join(' · ')
  const border = selected ? 'border-accent-edge bg-accent-muted ring-2 ring-accent-edge' : tone === 'danger' ? 'border-danger bg-surface-raised' : tone === 'warn' ? 'border-warn bg-surface-raised' : 'border-edge bg-surface-raised hover:bg-surface-overlay'
  return (
    <li
      // mushi-mushi-allowlist: each card sits at the place journeyLayout.ts gives it
      className="ml-(--map-indent) min-w-0 @3xl/map:absolute @3xl/map:top-(--map-y) @3xl/map:left-(--map-x) @3xl/map:ml-0 @3xl/map:w-(--map-w)"
      style={{ '--map-x': `${p.x}%`, '--map-y': `${p.y}px`, '--map-w': `${p.width}%`, '--map-card': `${MAP_CARD}px`, '--map-indent': `${p.column * 0.75}rem` } as CSSProperties}
    >
      {p.from && p.from.moves > 0 && (
        <span className="text-xs text-fg-secondary tabular-nums @3xl/map:absolute @3xl/map:top-1/2 @3xl/map:right-full @3xl/map:mr-1 @3xl/map:-translate-y-1/2 @3xl/map:rounded-sm @3xl/map:bg-surface-raised @3xl/map:px-0.5 @3xl/map:text-sm @3xl/map:font-semibold @3xl/map:text-fg" data-testid="journey-moves">
          {p.from.moves}
          <span className="@3xl/map:sr-only"> from {p.from.path}</span>
        </span>
      )}
      <Tooltip className="w-full" content={[node.path, ...issueSentences(node)].join('. ')}>
      <button
        type="button"
        onClick={() => onSelect(selected ? null : node.path)}
        aria-pressed={selected}
        className={`flex min-h-(--map-card) w-full flex-col justify-center overflow-hidden rounded-sm border px-2 py-1 @3xl/map:h-(--map-card) @3xl/map:px-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${border}`}
        data-testid="journey-page"
      >
        <span className="w-full truncate text-sm font-semibold text-fg">{node.path}</span>
        {facts && <span className="w-full truncate text-xs text-fg-secondary @3xl/map:text-2xs">{facts}</span>}
        {(node.broken || issue || p.isRoot) && (
          <span className={`flex w-full min-w-0 items-center gap-1 text-xs ${tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-fg-secondary'}`}>
            {tone && <StatusGlyph tone={tone} />}
            <span className="truncate">{node.broken ? KIND_LABEL.broken : issue ? KIND_LABEL[issue] : 'Start page'}</span>
            {node.issues.length > 1 && <span className="shrink-0">+{node.issues.length - 1}</span>}
          </span>
        )}
      </button>
      </Tooltip>
    </li>
  )
}

/** What the page's short words mean, worst first, each once. */
function issueSentences(node: JourneyMap['nodes'][number]): string[] {
  const kinds = new Set([...(node.broken ? ['broken' as const] : []), ...node.issues])
  return [...kinds].map((k) => `${KIND_LABEL[k]}: ${KIND_SENTENCE[k].replace(/\.$/, '')}`)
}

/** Every way in and out of the picked page, drawn on the map or not. */
function PickedPage({ map, path, hasScan, counted, onClear }: { map: JourneyMap; path: string; hasScan: boolean; counted: boolean; onClear: () => void }) {
  const node = map.nodes.find((n) => n.path === path)!
  const byMoves = (a: { moves: number }, b: { moves: number }) => b.moves - a.moves
  const came = map.edges.filter((e) => e.to === path && e.from !== path && e.moves > 0).sort(byMoves)
  const went = map.edges.filter((e) => e.from === path && e.to !== path && e.moves > 0).sort(byMoves)
  const unused = map.edges.filter((e) => e.from === path && e.to !== path && e.moves === 0)
  const facts = [
    counted && node.visits > 0 ? `${node.visits} visits, ${node.entries} started here` : null,
    node.exitRate != null ? `${percent(node.exitRate)} of them end here` : null,
    node.depth != null && node.depth > 0 ? `${node.depth} ${node.depth === 1 ? 'click' : 'clicks'} from the start page` : null,
    node.inScan ? `${node.inbound ?? 0} links in, ${node.outbound ?? 0} out` : hasScan ? 'not found by the scan' : null,
  ].filter(Boolean)
  const list = (edges: typeof came, end: 'from' | 'to') => edges.map((e) => `${e[end]} ${e.moves}${hasScan && !e.linked ? ' (no link)' : ''}`).join(' · ')
  return (
    <section aria-label={`About ${path}`} className="flex flex-col gap-1.5 border-t border-rule-subtle pt-3 text-sm" data-testid="journey-picked">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 font-semibold wrap-anywhere text-fg">{path}</h3>
        <Btn kind="quiet" size="sm" variant="ghost" onClick={onClear}>
          Show every page
        </Btn>
      </div>
      {facts.length > 0 && <p className="text-fg-secondary">{facts.join(' · ')}</p>}
      {issueSentences(node).map((words) => <p key={words} className="text-fg">{words}.</p>)}
      <dl className="flex flex-col gap-1">
        {came.length > 0 && <Way label="People come from">{list(came, 'from')}</Way>}
        {went.length > 0 && <Way label="People go to">{list(went, 'to')}</Way>}
        {unused.length > 0 && <Way label="Links nobody used">{unused.map((e) => e.to).join(' · ')}</Way>}
      </dl>
    </section>
  )
}

function Way({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-fg-secondary">{label}</dt>
      <dd className="min-w-0 wrap-anywhere text-fg">{children}</dd>
    </div>
  )
}
