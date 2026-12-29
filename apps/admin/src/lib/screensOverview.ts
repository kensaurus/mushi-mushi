/**
 * FILE: apps/admin/src/lib/screensOverview.ts
 * PURPOSE: Order and group the Screens overview: worst score first, by
 *          status, with screens that were not scored set aside. A scored
 *          group's heading has a stable hash. A filter, an open screen, or
 *          a selected finding keeps that group open and says how to close it.
 *
 * The map used to lay every screen out by its path, so a check that scored
 * two screens and left twenty-three unscored was one alphabetical grid.
 */

import { groupScreens, screenSection, sectionLabel } from './screens'

export type ScreenSort = 'worst' | 'name' | 'area'
export type ScreenLayout = 'tiles' | 'list'
export type ScreenGroupId = 'needsWork' | 'ok' | 'good' | 'same' | 'launch' | 'unreached' | 'unscored'
type GroupTone = 'danger' | 'warn' | 'ok' | 'neutral'

export interface OverviewScreen {
  key: string
  label: string
  row: { overall: number; sameAs?: string | null; issues?: ReadonlyArray<{ causeKey?: string | null }> } | null
  notReached?: string | null
  looksLikeHome?: boolean
  budgetLeft?: boolean
  notLoaded?: boolean
  notFound?: boolean
}

const ORDER: ScreenGroupId[] = ['needsWork', 'ok', 'good', 'same', 'launch', 'unreached', 'unscored']

const LABEL: Record<ScreenGroupId, string> = {
  needsWork: 'Needs work',
  ok: 'OK with problems',
  good: 'Good',
  same: 'Same as another screen',
  launch: 'Looks like the launch screen',
  unreached: "Didn't reach",
  unscored: 'Not scored',
}

/** Which status group a screen belongs in. Launch-lookalikes and screens the capture did not reach stay in their own groups. */
function screenGroupId(s: OverviewScreen): ScreenGroupId {
  if (s.notReached != null) return 'unreached'
  if (s.looksLikeHome) return 'launch'
  if (s.row?.sameAs) return 'same'
  if (!s.row) return 'unscored'
  if (s.row.overall <= 4) return 'needsWork'
  if (s.row.overall <= 6) return 'ok'
  return 'good'
}

/** The chip colour: the worst score in the group, grey when nothing was scored. */
function groupTone(worst: number | null): GroupTone {
  if (worst == null) return 'neutral'
  if (worst <= 4) return 'danger'
  if (worst <= 6) return 'warn'
  return 'ok'
}

/**
 * Small tiles, not tall pictures. Every group starts closed in ScreensGrid;
 * this only picks the tile. A group with no score of its own stays small
 * once opened, so a check that left most screens unscored does not fill the page.
 */
function groupCollapsed(id: ScreenGroupId): boolean {
  return id === 'same' || id === 'launch' || id === 'unreached' || id === 'unscored'
}

/** A duplicate is shown, never scored again: its number does not rank or colour a group. */
function countedScore(s: OverviewScreen): number | null {
  if (!s.row || s.row.sameAs) return null
  return s.row.overall
}

function byLabel(a: { label: string; key: string }, b: { label: string; key: string }): number {
  return a.label.localeCompare(b.label) || a.key.localeCompare(b.key)
}

/** Area order follows the map's sections: one-screen sections share Pages, home first, then each section's own screens. */
function byArea<T extends OverviewScreen>(items: readonly T[]): T[] {
  return groupScreens(items).flatMap((g) => [...g.items].sort((a, b) => sectionLabel(screenSection(a.key)).localeCompare(sectionLabel(screenSection(b.key))) || byLabel(a, b)))
}

/** Worst score first. Screens with no score follow the ones that have one. */
function sortScreens<T extends OverviewScreen>(items: readonly T[], sort: ScreenSort): T[] {
  const out = [...items]
  if (sort === 'name') return out.sort(byLabel)
  if (sort === 'area') return byArea(out)
  return out.sort((a, b) => {
    const as = countedScore(a)
    const bs = countedScore(b)
    if (as == null && bs == null) return byLabel(a, b)
    if (as == null) return 1
    if (bs == null) return -1
    return as - bs || byLabel(a, b)
  })
}

export interface ScreenGroup<T> {
  id: ScreenGroupId
  label: string
  count: number
  tone: GroupTone
  collapsed: boolean
  items: T[]
}

export function overviewGroups<T extends OverviewScreen>(screens: readonly T[], sort: ScreenSort): Array<ScreenGroup<T>> {
  const buckets = new Map<ScreenGroupId, T[]>()
  for (const s of screens) {
    const id = screenGroupId(s)
    buckets.set(id, [...(buckets.get(id) ?? []), s])
  }
  return ORDER.filter((id) => (buckets.get(id)?.length ?? 0) > 0).map((id) => {
    const items = sortScreens(buckets.get(id) ?? [], sort)
    const scores = items.flatMap((s) => {
      const n = countedScore(s)
      return n == null ? [] : [n]
    })
    const worst = scores.length ? Math.min(...scores) : null
    const count = items.length
    return { id, label: LABEL[id], count, tone: groupTone(worst), collapsed: groupCollapsed(id), items }
  })
}

/** Why a group has no score, one muted line under its header (lead 2026-12-07: "why no score?"). */
/** A group's colour as the sign the score bar uses: the same shape for a state everywhere on the page. */
export function groupSign(tone: GroupTone): 'danger' | 'warn' | 'ok' | 'off' {
  return tone === 'neutral' ? 'off' : tone
}

/**
 * Why each screen in "Not scored" has no score. The line above counts only those the budget missed
 * ("2 screens were not scored") while the group counts every one (4): the reasons add up here.
 */
export function unscoredReasons(items: readonly OverviewScreen[]): string | null {
  const count = (f: (s: OverviewScreen) => boolean | undefined) => items.filter(f).length
  const notFound = count((s) => s.notFound)
  const notLoaded = count((s) => !s.notFound && s.notLoaded)
  const budget = count((s) => !s.notFound && !s.notLoaded && s.budgetLeft)
  const other = items.length - notFound - notLoaded - budget
  if (notFound + notLoaded + other === 0) return null
  return `${[
    budget ? `${budget} left when the AI budget ran out` : null,
    notLoaded ? `${notLoaded} did not finish loading` : null,
    notFound ? `${notFound} not found on your site` : null,
    other ? `${other} not reviewed yet` : null,
  ].filter(Boolean).join(', ')}.`
}

export function groupNote(id: ScreenGroupId): string | null {
  if (id === 'unreached') return 'The capture tried each link and landed on another screen, so these have no score.'
  if (id === 'launch') return 'No words to compare them with the launch screen, so they are not scored yet.'
  return null
}

/** Hash target for a scored group's heading (`#screens-group-needsWork-heading`). */
export function screenGroupHeadingId(id: ScreenGroupId): string {
  return `screens-group-${id}-heading`
}

function isGroupId(id: string): id is ScreenGroupId {
  return (ORDER as readonly string[]).includes(id)
}

/**
 * The group a hash names. Accepts the heading id and the same id without
 * `-heading`, so a heading link and a hand-written hash open the same group.
 */
export function screenGroupIdFromHash(hash: string): ScreenGroupId | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const prefix = 'screens-group-'
  if (!decoded.startsWith(prefix)) return null
  let id = decoded.slice(prefix.length)
  if (id.endsWith('-heading')) id = id.slice(0, -'-heading'.length)
  return isGroupId(id) ? id : null
}

/**
 * Why the disclosure cannot close the group, and what does. An open screen
 * covers a finding on that screen: closing the screen clears both.
 */
export function groupHeldNote(label: string, filterOn: boolean, screenOpen: boolean, findingSelected: boolean): string | null {
  if (filterOn && screenOpen) return `Stays open while the ${label} filter is on and a screen in it is open. Select ${label} again and close that screen to close it.`
  if (filterOn && findingSelected) return `Stays open while the ${label} filter is on and a finding in it is selected. Select ${label} again and clear that finding to close it.`
  if (filterOn) return `Stays open while the ${label} filter is on. Select ${label} again to close it.`
  if (screenOpen) return 'Stays open while a screen in it is open. Close that screen to close it.'
  if (findingSelected) return 'Stays open while a finding in it is selected. Clear that finding to close it.'
  return null
}

/** `?screen=` or `?finding=` names a screen in this group, so a closed group opens. */
export function groupHolds(items: readonly OverviewScreen[], focusKey: string | null, focusFinding: string | null): boolean {
  return items.some((s) => s.key === focusKey || (!!focusFinding && !!s.row?.issues?.some((i) => i.causeKey === focusFinding)))
}
