/**
 * FILE: apps/admin/src/components/nav/PlaceMenu.tsx
 * PURPOSE: The console's one menu (ADR 0168): Home and All apps, the five steps of the work in order, and
 *          Settings. Every step says what it is for, open or closed (ADR 0177). The step you are in is open: the
 *          pages of a normal day, and the others behind one line that names two of them. What waits for you stands
 *          over the menu, once (NeedsYouBox, ADR 0176), so no page here carries a number.
 *
 *          - Beside the page a step is a link to its first page. In the phone's menu it folds open and
 *            shut, because a link there would close the menu.
 *          - Each step has its own colour (tokens `--color-step-*`), the same one the page's bar wears.
 *          - That line opens by hand. The page you are on is never behind it: it stands over it, so the menu keeps
 *            its height and the five steps and Settings stay in view (ADR 0176).
 *          - The dot walks down the line when a bug moved a step since your last look (lib/stepWalk).
 *          - The names come from the tree (lib/sidebarTree.ts), never from a list written here.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { BuiltNavItem } from '../../lib/buildNav'
import type { BugCounts } from '../../lib/bugCounts'
import { DAY_PAGES, JOURNEY_STEPS, NAV_PARENTS, type JourneyStepId, type NavParentId } from '../../lib/navRegistry'
import { useStepWalk } from '../../lib/stepWalk'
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
  /** What stands behind a page's name: the plan it needs, or how many apps need you. */
  after: (item: BuiltNavItem) => ReactNode
  onNavigate: () => void
}

const stepOf = (id: NavParentId): JourneyStepId | null => JOURNEY_STEPS.find((s) => s === id) ?? null

/** A step's pages: those of a normal day, and the others with their headings. One page alone is not folded away. */
function dayAndMore(step: JourneyStepId | null, groups: PlaceGroup[]): { day: PlaceGroup[]; more: PlaceGroup[] } {
  const isDay = (item: BuiltNavItem) => step === null || DAY_PAGES[step].includes(item.path)
  const pages = (of: PlaceGroup[]) => of.flatMap((g) => g.items)
  const more = groups.map((g) => ({ ...g, items: g.items.filter((i) => !isDay(i)) })).filter((g) => g.items.length > 0)
  if (step === null || pages(more).length < 2) return { day: groups, more: [] }
  return { day: [{ id: `${step}-day`, title: null, items: pages(groups).filter(isDay) }], more }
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

/** "Spam, Thank-you points and 3 more". The two shortest names: two long ones would take three lines. */
function namesAndMore(names: readonly string[]): string {
  const [first, second] = [...names].sort((a, b) => a.length - b.length)
  const rest = names.length - 2
  return rest > 0 ? `${first}, ${second} and ${rest}\u00a0more` : names.join(' and ')
}

function More({ groups, ...rows }: RowProps & { groups: PlaceGroup[] }) {
  const pages = groups.flatMap((g) => g.items)
  const [open, setOpen] = useState(false)
  const here = pages.filter((p) => rows.isCurrent(p.path))
  // The page you are on stands above the button, so the button neither names nor counts it. Open, the page stands in
  // the list, and the button keeps its words: a press must not rename it.
  const others = pages.filter((p) => !here.includes(p))
  const listId = `nav-more-${groups[0]!.id}`
  return (
    <>
      {!open && here.length > 0 ? <Rows groups={[{ id: `${groups[0]!.id}-here`, title: null, items: here }]} inStep {...rows} /> : null}
      {others.length > 0 ? (
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)} className="nav-more tap" data-testid="nav-more">
          <span className="min-w-0 flex-1"><span className="sr-only">More pages: </span>{namesAndMore(others.map((p) => p.label))}</span>
          <IconChevronRight className={`mt-1 size-3 shrink-0 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
      ) : null}
      <div id={listId} hidden={!open}>{open ? <Rows groups={groups} inStep {...rows} /> : null}</div>
    </>
  )
}

export function PlaceMenu({ places, here, foot, folds = false, projectId = null, bugs = null, ...rows }: RowProps & {
  places: MenuPlace[]
  here: NavParentId | null
  /** Under a place's pages. */
  foot?: (place: MenuPlace) => ReactNode
  /** The phone's menu: a step opens and shuts in place. */
  folds?: boolean
  /** The app and where its bugs are, for the dot on the line. */
  projectId?: string | null
  bugs?: BugCounts | null
}) {
  const [walk, walked] = useStepWalk(projectId, bugs)
  const [byHand, setByHand] = useState<NavParentId | 'none' | null>(null)
  const open = (folds ? byHand : null) ?? here
  const home = places.find((p) => p.id === 'home')
  return (
    <div data-testid="place-menu" data-place={here ?? undefined}>
      {home ? <Rows groups={home.groups} inStep={false} {...rows} /> : null}
      <ul className="mt-1 border-t border-rule-subtle pt-1">
        {places.filter((p) => p.id !== 'home').map((place) => {
          const { title, say, path } = NAV_PARENTS[place.id]
          const step = stepOf(place.id)
          const { day, more } = dayAndMore(step, place.groups)
          // The dot starts at the step before the one a bug walked into, and goes the length of its row.
          const walks = walk !== null && step !== null && JOURNEY_STEPS.indexOf(step) === JOURNEY_STEPS.indexOf(walk) - 1
          const isOpen = open === place.id
          const listId = `nav-place-${place.id}`
          const head = (
            <>
              {step ? (
                <span aria-hidden="true" className="step-number relative z-1">{JOURNEY_STEPS.indexOf(step) + 1}</span>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-base leading-tight font-semibold text-fg">{title}</span>
                {say ? <span className="block text-xs leading-tight text-fg-secondary">{say}</span> : null}
              </span>
              {folds ? <IconChevronRight className={`mt-1.5 size-3 shrink-0 text-fg-muted motion-safe:transition-transform ${isOpen ? 'rotate-90' : ''}`} /> : null}
            </>
          )
          const look = 'tap flex w-full items-start gap-2.5 rounded-sm px-2.5 text-left hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand'
          return (
            <li key={place.id} data-place-row={place.id} data-menu-step={step ? place.id : undefined} data-here={here === place.id ? '' : undefined} className={step ? 'menu-step relative' : 'mt-1 border-t border-rule-subtle pt-1'}>
              {walks ? <span aria-hidden="true" className="menu-walker" data-testid="menu-walker" onAnimationEnd={walked} /> : null}
              {folds ? (
                <button type="button" aria-expanded={isOpen} aria-controls={listId} onClick={() => setByHand(isOpen ? 'none' : place.id)} data-testid={`nav-place-toggle-${place.id}`} className={`${look} min-h-11 py-1`}>
                  {head}
                </button>
              ) : (
                <Link to={path!} onClick={rows.onNavigate} aria-current={here === place.id ? 'step' : undefined} data-testid={`nav-place-${place.id}-link`} className={`${look} py-0.5`}>
                  {head}
                </Link>
              )}
              {isOpen ? (
                <div id={listId} className={`pb-1 ${step ? 'pl-8' : ''}`}>
                  <Rows groups={day} inStep {...rows} />
                  {more.length > 0 ? <More key={place.id} groups={more} {...rows} /> : null}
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
