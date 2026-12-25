/**
 * FILE: apps/admin/src/lib/bugMap.ts
 * PURPOSE: What the map on Similar bugs draws: the groups on the list, and the parts and pages their
 *          reports name. The same source as the list and a group's own drawing, so the three agree.
 *          Until 2026-12-24 it drew the stored graph, which held the newest 200 items, kept most of them
 *          without a link, and took a Sentry address (/issues/123) for a page of the app.
 */

import { groupName, groupPlaces, isStillOpen, type BugGroup, type GroupPlace } from './bugGroups'

export interface MapItem {
  id: string
  kind: 'group' | GroupPlace['kind']
  name: string
  /** For a group: its id on the list, how many reports it holds, and whether one is open. */
  group?: { id: string; members: number; open: boolean }
  /** For a place: how many groups name it. */
  groups?: number
  /** The app's id, only while more than one app is on the map: two apps can have a page of the same name. */
  app?: string
}

export interface MapLink {
  id: string
  from: string
  to: string
}

export interface BugMapData {
  items: MapItem[]
  links: MapLink[]
  /** Groups whose reports name no place: no line leads anywhere, so they are only counted. */
  unplaced: number
  /** Places more than one group names. */
  shared: number
}

/** Places drawn at first. More than this and the lines can no longer be followed. */
export const MOST_SHARED = 10

/** `sharedOnly` draws only the places most groups meet at, and those groups. */
export function bugMapData(groups: readonly BugGroup[], sharedOnly: boolean): BugMapData {
  const places = new Map<string, { place: GroupPlace; app: string; groups: string[]; open: boolean }>()
  const severalApps = new Set(groups.map((g) => g.project_id)).size > 1
  let unplaced = 0
  for (const g of groups) {
    const named = groupPlaces(g.reports)
    if (named.length === 0) unplaced += 1
    for (const place of named) {
      // The app is part of it: /home of one app is not /home of another.
      const id = `${place.kind}:${g.project_id}:${place.name}`
      const at = places.get(id)
      if (at) {
        at.groups.push(g.id)
        at.open ||= isStillOpen(g)
      } else places.set(id, { place, app: g.project_id, groups: [g.id], open: isStillOpen(g) })
    }
  }
  // Where something is still open comes first: the most named place may be all closed.
  const ranked = [...places].sort(([, a], [, b]) => Number(b.open) - Number(a.open) || b.groups.length - a.groups.length || a.place.name.localeCompare(b.place.name))
  const drawn = sharedOnly ? ranked.filter(([, p]) => p.groups.length > 1).slice(0, MOST_SHARED) : ranked
  const links = drawn.flatMap(([id, p]) => p.groups.map((g): MapLink => ({ id: `${g}>${id}`, from: g, to: id })))
  const linked = new Set(links.map((l) => l.from))
  return {
    items: [
      ...groups.filter((g) => linked.has(g.id)).map((g): MapItem => ({ id: g.id, kind: 'group', name: groupName(g).name, group: { id: g.id, members: g.members, open: isStillOpen(g) }, ...(severalApps ? { app: g.project_id } : {}) })),
      ...drawn.map(([id, p]): MapItem => ({ id, kind: p.place.kind, name: p.place.name, groups: p.groups.length, ...(severalApps ? { app: p.app } : {}) })),
    ],
    links,
    unplaced,
    shared: [...places.values()].filter((p) => p.groups.length > 1).length,
  }
}

const ROW = 40
const GAP = 24

/**
 * Where everything stands: groups on the left, what they name on the right, one block per set that hangs
 * together, the ones with something open first, then the one with the most named place, in as many columns
 * as fit. The items' own order is kept within a block, and
 * each group stands near the places it names.
 */
export function planMap(items: readonly MapItem[], links: readonly MapLink[], opts: { width: number; chip: number; between: number }): Map<string, { x: number; y: number }> {
  const next = new Map<string, string[]>(items.map((i) => [i.id, []]))
  for (const l of links) {
    next.get(l.from)?.push(l.to)
    next.get(l.to)?.push(l.from)
  }
  const isGroup = new Set(items.flatMap((i) => (i.kind === 'group' ? [i.id] : [])))
  const openGroups = new Set(items.flatMap((i) => (i.group?.open ? [i.id] : [])))
  const seen = new Set<string>()
  const blocks: string[][] = []
  for (const { id } of items) {
    if (seen.has(id)) continue
    seen.add(id)
    const block = [id]
    for (let i = 0; i < block.length; i += 1) for (const n of next.get(block[i]!) ?? []) if (!seen.has(n)) { seen.add(n); block.push(n) }
    blocks.push(block)
  }
  const sides = blocks.map((b) => {
    const right = items.flatMap((i) => (i.kind !== 'group' && b.includes(i.id) ? [i.id] : []))
    const middle = (id: string) => { const to = next.get(id)!.map((n) => right.indexOf(n)); return to.reduce((sum, n) => sum + n, 0) / to.length }
    const left = b.filter((id) => isGroup.has(id)).sort((a, c) => middle(a) - middle(c))
    return { left, right, rows: Math.max(left.length, right.length), most: Math.max(0, ...right.map((id) => next.get(id)?.length ?? 0)), open: left.some((id) => openGroups.has(id)) }
  }).sort((a, b) => Number(b.open) - Number(a.open) || b.most - a.most || b.rows - a.rows)

  const column = opts.chip * 2 + opts.between
  const heights = Array.from({ length: Math.max(1, Math.floor((opts.width + GAP * 2) / (column + GAP * 2))) }, () => 0)
  const at = new Map<string, { x: number; y: number }>()
  for (const b of sides) {
    const c = heights.indexOf(Math.min(...heights))
    const top = heights[c]!
    const stand = (ids: string[], dx: number) => ids.forEach((id, i) => at.set(id, { x: c * (column + GAP * 2) + dx, y: top + i * ROW }))
    stand(b.left, 0)
    stand(b.right, opts.chip + opts.between)
    heights[c] = top + b.rows * ROW + GAP
  }
  return at
}
