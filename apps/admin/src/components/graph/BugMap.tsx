/**
 * FILE: apps/admin/src/components/graph/BugMap.tsx
 * PURPOSE: The second view of Similar bugs: every group with the parts and pages it names, drawn at a
 *          size that can be read, or as a table. Only the kinds on the map have a key. On a phone the
 *          names on a drawing are cut to a few letters, so the places are a list there, each with its groups.
 */

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Background, Handle, Panel, Position, ReactFlow, useReactFlow, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { bugMapData, MOST_SHARED, planMap, type MapItem, type MapLink } from '../../lib/bugMap'
import type { BugGroup } from '../../lib/bugGroups'
import { pluralizeWithCount } from '../../lib/format'
import { appLink } from '../../lib/openApp'
import { placeName } from '../../lib/placeName'
import { componentReportsHref } from '../../lib/reportsListFilters'
import { readVizToken } from '../../lib/vizTokens'
import { useMediaQuery } from '../../lib/useMediaQuery'
import { useTheme } from '../../lib/useTheme'
import { IconClose } from '../icons'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, Input, SegmentedControl } from '../ui'
import { PLACE_WORD, PlaceSign } from './PlaceSign'

type View = 'map' | 'table'

export function BugMap({ groups, appName }: { groups: readonly BugGroup[]; appName: (id: string) => string }) {
  const [view, setView] = useState<View>('map')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const everything = useMemo(() => bugMapData(groups, false), [groups])
  const [all, setAll] = useState<boolean | null>(null)
  const phone = useMediaQuery('(max-width: 639.98px)')
  // Where groups meet is what the list cannot show; an app without such a place gets the whole map.
  const sharedOnly = everything.shared > 0 && all !== true
  const data = useMemo(() => (sharedOnly ? bugMapData(groups, true) : everything), [groups, everything, sharedOnly])

  const needle = search.trim().toLowerCase()
  const { items, links } = useMemo(() => {
    if (!needle) return data
    const hit = new Set(everything.items.filter((i) => i.name.toLowerCase().includes(needle)).map((i) => i.id))
    const kept = everything.links.filter((l) => hit.has(l.from) || hit.has(l.to))
    const ends = new Set(kept.flatMap((l) => [l.from, l.to]))
    return { items: everything.items.filter((i) => ends.has(i.id)), links: kept }
  }, [data, everything, needle])
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const nameApp = (item: MapItem) => (item.app ? appName(item.app) : null)

  // One example of each sign that is on the map now.
  const signs = [...new Map(items.map((i) => [wordOf(i), i])).values()]
  const places = everything.items.length - (groups.length - everything.unplaced)

  return (
    <section aria-label="Map" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl<View> size="sm" ariaLabel="Show it as" value={view} options={[{ id: 'map', label: phone ? 'Places' : 'Map' }, { id: 'table', label: 'Table' }]} onChange={setView} />
        <Input placeholder="Search groups and places…" aria-label="Search groups and places" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 w-56 text-sm! max-sm:min-h-10" />
        {everything.shared > 0 && !needle ? (
          <SegmentedControl<'shared' | 'all'>
            size="sm"
            ariaLabel="Which places"
            value={sharedOnly ? 'shared' : 'all'}
            options={[{ id: 'shared', label: 'Most shared', count: Math.min(everything.shared, MOST_SHARED) }, { id: 'all', label: 'All places', count: places }]}
            onChange={(v) => { setAll(v === 'all'); setPicked(null) }}
          />
        ) : null}
        <ul aria-label="What the signs mean" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-secondary">
          {signs.map((i) => <li key={wordOf(i)} className="inline-flex items-center gap-1.5"><Sign item={i} /> {wordOf(i)}</li>)}
        </ul>
      </div>
      <p className="text-sm text-fg-secondary" data-testid="map-says">
        {phone ? 'Each place with the groups whose reports name it.' : 'A line means a report in the group names that place.'}
        {sharedOnly && !needle ? ' These are places several groups name, the ones with something open first.' : null}
        {everything.unplaced > 0 && !sharedOnly && !needle ? ` ${pluralizeWithCount(everything.unplaced, 'group')} without a place ${everything.unplaced === 1 ? 'is' : 'are'} not shown.` : null}
      </p>
      {items.length === 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="map-empty">{needle ? 'Nothing matches this search.' : 'No group names a page or part of the app yet, so there is nothing to show.'}</p>
      ) : view === 'table' ? (
        <MapTable links={links} byId={byId} nameApp={nameApp} />
      ) : phone ? (
        <PlaceList items={items} links={links} byId={byId} nameApp={nameApp} />
      ) : (
        <MapCanvas key={`${sharedOnly}:${needle}`} items={items} links={links} byId={byId} picked={picked} onPick={setPicked} nameApp={nameApp} />
      )}
    </section>
  )
}

function Sign({ item }: { item: Pick<MapItem, 'kind' | 'group'> }) {
  if (item.kind === 'group') return <StatusGlyph tone={item.group?.open ? 'warn' : 'ok'} label={item.group?.open ? 'Still open' : 'All closed'} />
  return <PlaceSign kind={item.kind} />
}

const wordOf = (item: Pick<MapItem, 'kind' | 'group'>) => (item.kind === 'group' ? (item.group?.open ? 'Group with something open' : 'Group, all closed') : PLACE_WORD[item.kind])

/** A name that leads somewhere: a group to the list, a part to its bugs. A page has no list of its own. */
function ItemLink({ item }: { item: MapItem }) {
  const here = item.group ? `/graph?group=${item.group.id}` : item.kind === 'part' ? componentReportsHref(item.name) : null
  // Several apps on the map: the link opens in the app the thing belongs to.
  const to = here && item.app ? appLink(here, item.app) : here
  const { short, folder } = item.group ? { short: item.name, folder: null } : placeName(item.name)
  return (
    <>
      {to ? <Link to={to} className="font-medium text-accent-foreground hover:underline">{short}</Link> : <span className="font-medium text-fg">{short}</span>}
      {folder ? <span className="text-xs text-fg-secondary"> {folder}</span> : null}
    </>
  )
}

type NameApp = (item: MapItem) => string | null

/** The map on a phone: places with something open first, and the groups under each. */
function PlaceList({ items, links, byId, nameApp }: { items: readonly MapItem[]; links: readonly MapLink[]; byId: ReadonlyMap<string, MapItem>; nameApp: NameApp }) {
  return (
    <ul aria-label="Places and their groups" className="border-t border-rule-subtle" data-testid="map-places">
      {items.filter((i) => i.kind !== 'group').map((place) => (
        <li key={place.id} className="border-b border-rule-subtle py-2">
          <p className="flex min-w-0 items-baseline gap-2 text-sm">
            <span className="self-center"><Sign item={place} /></span>
            <span className="min-w-0 flex-1 wrap-anywhere"><span className="sr-only">{wordOf(place)} </span><ItemLink item={place} />{nameApp(place) ? <span className="text-fg-secondary"> in {nameApp(place)}</span> : null}</span>
            <span className="shrink-0 tabular-nums text-fg-secondary">{pluralizeWithCount(place.groups ?? 0, 'group')}</span>
          </p>
          <ul aria-label={`Groups that name ${place.name}`} className="pl-5.5">
            {links.filter((l) => l.to === place.id).map((l) => byId.get(l.from)).map((g) => (g ? (
              <li key={g.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 text-sm">
                <Sign item={g} />
                <span className="min-w-0 truncate py-1.5" title={g.name}><ItemLink item={g} /></span>
                <span className="tabular-nums text-fg-muted" title={pluralizeWithCount(g.group?.members ?? 0, 'report')}>{g.group?.members}</span>
              </li>
            ) : null))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function MapTable({ links, byId, nameApp }: { links: readonly MapLink[]; byId: ReadonlyMap<string, MapItem>; nameApp: NameApp }) {
  const apps = [...byId.values()].some((i) => i.app)
  return (
    <div className="overflow-x-auto">
      <table className="data-table data-table-flush" aria-label="Groups and the places they name">
        <thead><tr><th>Group</th><th className="text-right">Reports</th><th>Place</th><th>Kind</th>{apps ? <th>App</th> : null}</tr></thead>
        <tbody>
          {links.map((l) => {
            const [from, to] = [byId.get(l.from), byId.get(l.to)]
            return from && to ? (
              <tr key={l.id}>
                <td className="max-w-96 wrap-break-word"><ItemLink item={from} /></td>
                <td className="text-right tabular-nums">{from.group?.members}</td>
                <td className="max-w-96 wrap-anywhere"><ItemLink item={to} /></td>
                <td className="whitespace-nowrap text-fg-secondary">{wordOf(to)}</td>
                {apps ? <td className="wrap-anywhere text-fg-secondary">{nameApp(to)}</td> : null}
              </tr>
            ) : null
          })}
        </tbody>
      </table>
    </div>
  )
}

interface ChipData extends Record<string, unknown> {
  item: MapItem
  app: string | null
  picked: boolean
  dim: boolean
}

function Chip({ data, width }: { data: ChipData; width?: number }) {
  const { item, app, picked, dim } = data
  return (
    <div
      data-keep-frame=""
      title={`${wordOf(item)}: ${item.name}${app ? ` in ${app}` : ''}`}
      className={`flex h-8 items-center gap-2 border bg-surface-raised px-2.5 text-sm font-medium text-fg ${item.group ? 'rounded-md' : 'rounded-sm'} ${picked ? 'border-accent ring-2 ring-accent' : 'border-edge'} ${dim ? 'opacity-40' : ''}`}
      style={{ width }}
    >
      <Handle type="target" position={Position.Left} className="border-0! bg-transparent!" />
      <Handle type="source" position={Position.Right} className="border-0! bg-transparent!" />
      <Sign item={item} />
      <span className="min-w-0 truncate">{item.group ? item.name : placeName(item.name).short}</span>
      {app && !item.group ? <span className="min-w-0 max-w-28 shrink-0 truncate text-fg-secondary">{app}</span> : null}
      {item.group ? <span className="ml-auto shrink-0 tabular-nums text-fg-secondary">{item.group.members}</span> : (item.groups ?? 0) > 1 ? <span className="ml-auto shrink-0 text-fg-secondary">{item.groups} groups</span> : null}
    </div>
  )
}
const NODE_KINDS = { chip: Chip }

/** Under this the names on the map can no longer be read, so the map opens at its top left instead of whole. */
const READABLE = 0.85

function MapCanvas({ items, links, byId, picked, onPick, nameApp }: { nameApp: NameApp; items: readonly MapItem[]; links: readonly MapLink[]; byId: ReadonlyMap<string, MapItem>; picked: string | null; onPick: (id: string | null) => void }) {
  const box = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => { setWidth(box.current?.getBoundingClientRect().width ?? 0) }, [])
  const { resolved } = useTheme()
  const between = width < 640 ? 40 : 90
  const room = width / READABLE - 32
  // As many columns as fit at the shortest useful name; the names take what is left.
  const columns = Math.max(1, Math.floor(room / (2 * 230 + between + 48)))
  const chip = width < 640 ? 150 : Math.min(380, Math.floor((room / columns - between - 48) / 2))
  const plan = useMemo(() => planMap(items, links, { width: room, chip, between }), [items, links, room, chip, between])
  const near = useMemo(() => new Set(links.flatMap((l) => (l.from === picked ? [l.to] : l.to === picked ? [l.from] : []))), [links, picked])
  const line = readVizToken('viz-graph-muted')

  const flowNodes: Node<ChipData>[] = items.map((item) => ({
    id: item.id, type: 'chip', position: plan.get(item.id) ?? { x: 0, y: 0 }, width: chip, height: 32,
    data: { item, app: nameApp(item), picked: picked === item.id, dim: picked !== null && picked !== item.id && !near.has(item.id) },
  }))
  const flowEdges: Edge[] = links.map((l) => {
    const off = picked !== null && l.from !== picked && l.to !== picked
    return { id: l.id, source: l.from, target: l.to, style: { stroke: line, strokeWidth: 1.5, opacity: off ? 0.2 : 1 } }
  })
  const item = picked ? byId.get(picked) : undefined

  return (
    // mushi-mushi-allowlist: the map takes the window's height that is left under its own line
    <div ref={box} className="h-[clamp(24rem,calc(100dvh-15rem),60rem)] min-w-0 border-y border-rule-subtle bg-surface-root" role="region" aria-label={`Map of ${pluralizeWithCount(items.length, 'thing')}. The table says the same in words.`} data-testid="bug-map">
      {width > 0 ? (
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_KINDS}
          onNodeClick={(_e, n) => onPick(n.id === picked ? null : n.id)}
          onPaneClick={() => onPick(null)}
          onInit={(flow) => {
            const b = flow.getNodesBounds(flow.getNodes())
            const h = box.current?.getBoundingClientRect().height ?? 0
            const zoom = Math.min(1, (width - 32) / b.width, (h - 32) / b.height)
            if (zoom >= READABLE) void flow.fitView({ padding: '16px', maxZoom: 1 })
            else void flow.setViewport({ x: 16 - b.x * READABLE, y: 16 - b.y * READABLE, zoom: Math.min(1, Math.max(READABLE, (width - 32) / b.width)) })
          }}
          minZoom={0.3}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
          nodesConnectable={false}
          preventScrolling={false}
          zoomOnScroll={false}
          panOnScroll
          colorMode={resolved === 'dark' ? 'dark' : 'light'}
        >
          <Background gap={24} color={readVizToken(resolved === 'dark' ? 'viz-node-border-dark' : 'viz-node-border-light')} />
          <Panel position="bottom-right"><Zoom /></Panel>
          {item ? (
            <Panel position="top-right">
              <div data-keep-frame="" className="layout-nested max-h-80 w-72 max-w-[calc(100vw-5rem)] overflow-y-auto rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm shadow-raised" data-testid="map-item">
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 wrap-break-word"><span className="block text-xs text-fg-secondary">{wordOf(item)}{nameApp(item) ? ` in ${nameApp(item)}` : ''}</span><ItemLink item={item} /></p>
                  <Btn kind="quiet" variant="invisible" size="sm" onClick={() => onPick(null)} aria-label="Close"><IconClose size={12} /></Btn>
                </div>
                <ul aria-label="Linked to" className="mt-2 flex flex-col gap-1 border-t border-rule-subtle pt-2">
                  {[...near].map((id) => byId.get(id)).map((n) => (n ? <li key={n.id} className="flex min-w-0 items-center gap-1.5"><Sign item={n} /> <span className="min-w-0 truncate" title={n.name}><ItemLink item={n} /></span></li> : null))}
                </ul>
              </div>
            </Panel>
          ) : null}
        </ReactFlow>
      ) : null}
    </div>
  )
}

function Zoom() {
  const flow = useReactFlow()
  const button = (label: string, sign: string, act: () => void) => (
    <button type="button" onClick={act} aria-label={label} title={label} className="inline-flex size-8 items-center justify-center text-sm text-fg hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:size-10">{sign}</button>
  )
  return (
    <div data-keep-frame="" className="flex divide-x divide-rule-subtle overflow-hidden rounded-md border border-edge bg-surface-raised">
      {button('Zoom out', '−', () => void flow.zoomOut({ duration: 200 }))}
      {button('Zoom in', '+', () => void flow.zoomIn({ duration: 200 }))}
      {button('Show the whole map', '⤢', () => void flow.fitView({ duration: 300, padding: '16px', maxZoom: 1 }))}
    </div>
  )
}
