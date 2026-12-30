/**
 * FILE: apps/admin/src/components/nav/PlaceMenu.tsx
 * PURPOSE: The console's one menu (ADR 0168): Home and All apps, the five steps of the work in order, and
 *          Settings. The step you are in is open and lists its pages. A closed step names its pages, so you
 *          can see where a thing is before you press, and a count stands beside the page it counts.
 *
 *          - Beside the page a step is a link to its first page. In the phone's menu it folds open and
 *            shut, because a link there would close the menu.
 *          - Each step has its own colour (tokens `--color-step-*`), the same one the page's bar wears.
 *          - The names come from the tree (lib/sidebarTree.ts), never from a list written here.
 *          - A count is only ever one the menu already read (lib/navBadges). Not read: nothing.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { BuiltNavItem } from '../../lib/buildNav'
import type { NavBadgeStatus } from '../../lib/navBadges'
import { JOURNEY_STEPS, NAV_PARENTS, type JourneyStepId, type NavParentId } from '../../lib/navRegistry'
import { IconChevronRight } from '../icons'

interface PlaceGroup {
  id: string
  title: string | null
  items: BuiltNavItem[]
}

export interface MenuPlace {
  id: NavParentId
  groups: PlaceGroup[]
}

interface RowProps {
  isCurrent: (path: string) => boolean
  /** The page's count and, for a page of a higher plan, its pill. */
  after: (item: BuiltNavItem) => ReactNode
  onNavigate: () => void
}

type StatusOf = (item: BuiltNavItem) => NavBadgeStatus | null

function stepNumber(id: NavParentId): number | null {
  const i = JOURNEY_STEPS.indexOf(id as JourneyStepId)
  return i === -1 ? null : i + 1
}

/** 0 something is wrong, 1 something waits, 2 a plain count, 3 nothing to say. */
function weight(status: NavBadgeStatus | null): number {
  if (!status) return 3
  if (status.tone === 'danger') return 0
  if (status.tone === 'warn') return 1
  return status.count == null ? 3 : 2
}

/**
 * @internal Exported for tests. The pages of a closed step, in the order they are named: what needs you first,
 * then one page of each group in turn, so a step of three parts does not name three pages of the first.
 */
export function namedPages(place: MenuPlace, status: StatusOf): Array<{ item: BuiltNavItem; status: NavBadgeStatus | null }> {
  const longest = Math.max(0, ...place.groups.map((g) => g.items.length))
  return Array.from({ length: longest }, (_, i) => place.groups.flatMap((g) => g.items.slice(i, i + 1)))
    .flat()
    .map((item) => ({ item, status: status(item) }))
    // A page named like its step says nothing new, unless it needs you.
    .filter(({ item, status: s }) => item.label !== NAV_PARENTS[place.id].title || weight(s) < 2)
    .sort((a, b) => weight(a.status) - weight(b.status))
}

const needsYou = (status: NavBadgeStatus | null) => status?.tone === 'danger' || status?.tone === 'warn'

function PageNames({ place, status }: { place: MenuPlace; status: StatusOf }) {
  return (
    <span className={`menu-names text-xs text-fg-secondary ${place.id === 'settings' ? 'menu-names-two' : ''}`} data-testid="nav-place-names">
      {namedPages(place, status).map(({ item, status: s }, i) => (
        <span key={item.path}>
          {i > 0 ? <span className="sr-only"> · </span> : null}
          <span className={needsYou(s) ? 'menu-need' : undefined} data-tone={needsYou(s) ? s?.tone : undefined} title={s?.label}>
            {s && s.count == null && needsYou(s) ? '! ' : ''}
            {item.label}
            {s?.count != null ? ` ${s.count > 99 ? '99+' : s.count}` : ''}
            {s ? <span className="sr-only"> ({s.label})</span> : null}
          </span>
        </span>
      ))}
    </span>
  )
}

function Rows({ groups, isCurrent, after, onNavigate, inStep }: RowProps & { groups: PlaceGroup[]; inStep: boolean }) {
  return groups.map((g) => (
    <div key={g.id} data-testid={g.title ? `nav-child-group-${g.id}` : undefined}>
      {g.title ? <p className="px-2.5 pt-2 pb-0.5 text-xs font-semibold text-fg-secondary">{g.title}</p> : null}
      {g.items.map((item) => (
        <Link
          key={item.path}
          to={item.path}
          onClick={onNavigate}
          aria-current={isCurrent(item.path) ? 'page' : undefined}
          title={item.description}
          className={`nav-link scroll-my-6 ${inStep ? 'text-sm' : 'text-base! font-semibold'}`}
        >
          <item.icon className="nav-link-icon" />
          <span className="min-w-0 flex-1 leading-snug text-fg">{item.label}</span>
          {after(item)}
        </Link>
      ))}
    </div>
  ))
}

export function PlaceMenu({ places, here, status, foot, folds = false, ...rows }: RowProps & {
  places: MenuPlace[]
  here: NavParentId | null
  status: StatusOf
  /** Under a place's pages. */
  foot?: (place: MenuPlace) => ReactNode
  /** The phone's menu: a step opens and shuts in place. */
  folds?: boolean
}) {
  const [byHand, setByHand] = useState<NavParentId | 'none' | null>(null)
  const open = (folds ? byHand : null) ?? here
  const home = places.find((p) => p.id === 'home')
  return (
    <div data-testid="place-menu" data-place={here ?? undefined}>
      {home ? <Rows groups={home.groups} inStep={false} {...rows} /> : null}
      <ul className="mt-1.5 border-t border-rule-subtle pt-1.5">
        {places.filter((p) => p.id !== 'home').map((place) => {
          const { title, say, path } = NAV_PARENTS[place.id]
          const step = stepNumber(place.id)
          const isOpen = open === place.id
          const listId = `nav-place-${place.id}`
          const head = (
            <>
              {step ? (
                <span aria-hidden="true" className="step-number relative z-1">{step}</span>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-base leading-snug font-semibold text-fg">{title}</span>
                {isOpen ? (say ? <span className="block text-xs text-fg-secondary">{say}</span> : null) : <PageNames place={place} status={status} />}
              </span>
              {folds ? <IconChevronRight className={`mt-1.5 size-3 shrink-0 text-fg-muted motion-safe:transition-transform ${isOpen ? 'rotate-90' : ''}`} /> : null}
            </>
          )
          const look = 'tap flex w-full items-start gap-2.5 rounded-sm px-2.5 py-1 text-left hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand'
          return (
            <li key={place.id} data-place-row={place.id} data-menu-step={step ? place.id : undefined} data-here={here === place.id ? '' : undefined} className={step ? 'menu-step relative' : 'mt-1.5 border-t border-rule-subtle pt-1.5'}>
              {folds ? (
                <button type="button" aria-expanded={isOpen} aria-controls={listId} onClick={() => setByHand(isOpen ? 'none' : place.id)} data-testid={`nav-place-toggle-${place.id}`} className={`${look} min-h-11`}>
                  {head}
                </button>
              ) : (
                <Link to={path!} onClick={rows.onNavigate} aria-current={here === place.id ? 'step' : undefined} data-testid={`nav-place-${place.id}-link`} className={look}>
                  {head}
                </Link>
              )}
              {isOpen ? (
                <div id={listId} className={`pb-1.5 ${step ? 'pl-8' : ''}`}>
                  <Rows groups={place.groups} inStep {...rows} />
                  {foot?.(place)}
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
