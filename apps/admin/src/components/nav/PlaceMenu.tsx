/**
 * FILE: apps/admin/src/components/nav/PlaceMenu.tsx
 * PURPOSE: The pages of one place, each with one short sentence on what it is for (ADR 0166). Beside
 *          the page on a wide screen it lists the step you are in; in the phone's menu every place is
 *          there, folded, with the step you are in open.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { BuiltNavItem } from '../../lib/buildNav'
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

function stepNumber(id: NavParentId): number | null {
  const i = JOURNEY_STEPS.indexOf(id as JourneyStepId)
  return i === -1 ? null : i + 1
}

function Rows({ groups, say, isCurrent, after, onNavigate }: RowProps & { groups: PlaceGroup[]; say: boolean }) {
  return groups.map((g) => (
    <div key={g.id} data-testid={g.title ? `nav-child-group-${g.id}` : undefined}>
      {g.title ? <p className="px-2.5 pt-3 pb-1 text-sm font-semibold text-fg-secondary">{g.title}</p> : null}
      {g.items.map((item) => (
        <Link
          key={item.path}
          to={item.path}
          onClick={onNavigate}
          aria-current={isCurrent(item.path) ? 'page' : undefined}
          className="nav-link items-start! gap-2.5!"
        >
          <item.icon className="nav-link-icon mt-0.5" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 leading-snug font-medium text-fg">
              <span className="min-w-0">{item.label}</span>
              {after(item)}
            </span>
            {say ? <span className="block text-sm leading-snug font-normal text-pretty text-fg-secondary">{item.description}</span> : null}
          </span>
        </Link>
      ))}
    </div>
  ))
}

/** The menu beside the page: the place you are in, and its pages. */
export function PlacePages({ place, ...rows }: RowProps & { place: MenuPlace }) {
  const { title, about } = NAV_PARENTS[place.id]
  const step = stepNumber(place.id)
  return (
    <div data-testid="place-pages" data-place={place.id}>
      <div className="px-2.5 pt-1 pb-2">
        <h2 className="text-base font-semibold text-fg">{step ? `${step}. ${title}` : title}</h2>
        {about ? <p className="mt-0.5 text-sm leading-snug text-pretty text-fg-secondary">{about}</p> : null}
      </div>
      <Rows groups={place.groups} say {...rows} />
    </div>
  )
}

/** The phone's menu: every place, one open at a time by default. */
export function AllPlaces({ places, here, marks, foot, ...rows }: RowProps & {
  places: MenuPlace[]
  here: NavParentId | null
  /** A folded place's count. */
  marks: (place: MenuPlace) => ReactNode
  /** Under a place's pages. */
  foot?: (place: MenuPlace) => ReactNode
}) {
  const [byHand, setByHand] = useState<NavParentId | 'none' | null>(null)
  const open = byHand ?? here
  return (
    <ul className="space-y-0.5">
      {places.map((place) => {
        const { title, say } = NAV_PARENTS[place.id]
        const step = stepNumber(place.id)
        const isOpen = open === place.id
        const listId = `nav-place-${place.id}`
        return (
          <li key={place.id}>
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={listId}
              onClick={() => setByHand(isOpen ? 'none' : place.id)}
              data-testid={`nav-place-toggle-${place.id}`}
              className="tap flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-left hover:bg-surface-overlay/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {step ? (
                <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full border-2 border-fg text-sm font-bold leading-none ${here === place.id ? 'bg-fg text-surface-raised' : 'text-fg'}`}>{step}</span>
              ) : null}
              <span className="min-w-0 flex-1 leading-tight">
                <span className="flex items-center gap-2 text-base font-semibold text-fg">{title}{isOpen ? null : marks(place)}</span>
                {say ? <span className="block text-sm text-fg-secondary">{say}</span> : null}
              </span>
              <IconChevronRight className={`size-3 shrink-0 text-fg-muted motion-safe:transition-transform ${isOpen ? 'rotate-90' : ''}`} />
            </button>
            {isOpen ? (
              <div id={listId} className="ml-3 border-l border-edge/40 pl-2">
                <Rows groups={place.groups} say={false} {...rows} />
                {foot?.(place)}
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
