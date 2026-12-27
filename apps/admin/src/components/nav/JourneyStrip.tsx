/**
 * FILE: apps/admin/src/components/nav/JourneyStrip.tsx
 * PURPOSE: The console's top menu: Home and the five steps of the work, in order (ADR 0166): Catch,
 *          Fix, Check, Ship, Improve. It says what each step gets you and what waits in it now, so a
 *          newcomer sees the whole way before they open a page.
 *
 *          - On Home it is drawn in full: one line runs through the steps, falls where something breaks
 *            and is level again once the fix is checked. Everywhere else it is one low row.
 *          - A number is only ever a count the menu already knows (lib/navBadges). Not known: nothing.
 *          - It is a menu, not a progress bar: every step opens at any time.
 *          - A phone has no room for it; its menu lists the same steps (nav/PlaceMenu).
 *          - The line is drawn once in a tab, the first time Home opens, and the bar under the open step
 *            goes to the next one you open. Both say where things are; nothing here moves on its own after that.
 */

import { motion } from 'framer-motion'
import { useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { stepBarTransition } from '../../lib/motion-tokens'
import { useMotionTransition } from '../../lib/useMotionTransition'
import { JOURNEY_STEPS, NAV_PARENTS, type JourneyStepId, type NavParentId } from '../../lib/navRegistry'

export interface StepNow {
  /** What waits in the step, in a few words. Null: nothing is known, so nothing is said. */
  line: string | null
  /** The count's own mark, as the menu draws it. */
  mark?: ReactNode
}

interface Props {
  place: NavParentId | null
  now: Partial<Record<JourneyStepId, StepNow>>
  /** Drawn in full (Home). */
  full: boolean
}

/** The line, in a 500 by 80 box stretched over the five steps: level, down at Catch, up through Fix, level from Check on. */
const LINE = 'M0 14H4C10 14 7 44 16 44H88C102 44 110 37 124 31L168 18C176 15 184 14 192 14H440C465 14 475 11 500 11'
const DIP = 'M4 14C10 14 7 44 16 44H88C102 44 110 37 124 31L168 18C176 15 184 14 192 14H4z'
/** Where the drawing starts under the strip's top edge. */
const LINE_TOP = 12
/** The y of each step's number on that line. */
const AT: Record<JourneyStepId, number> = { catch: 44, fix: 38, check: 14, ship: 14, improve: 14 }

const INK = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const PICTURE: Record<JourneyStepId, { top: number; art: ReactNode }> = {
  catch: {
    top: 25,
    art: (
      <>
        <ellipse cx="17" cy="19" rx="11" ry="9" className="fill-danger/75" />
        <path d="M17 10v18M13 10c0-4-3-5-5-5M21 10c0-4 3-5 5-5" />
        <path d="M12 17h.01M22 17h.01M13 23h.01M21 23h.01" strokeWidth="3" />
      </>
    ),
  },
  fix: {
    top: 3,
    art: (
      <>
        <rect x="3" y="6" width="28" height="21" rx="3" className="fill-surface-raised" />
        <path d="M12 12l-4 4.5 4 4.5M22 12l4 4.5-4 4.5" />
      </>
    ),
  },
  check: {
    top: 7,
    art: (
      <>
        <circle cx="15" cy="15" r="11" className="fill-surface-raised" />
        <path d="M23 23l8 8M10 15l4 4 7-8" />
      </>
    ),
  },
  ship: { top: 1, art: <path d="M8 25V3M8 4h19l-5 6 5 6H8" className="fill-ok/60" /> },
  improve: { top: 0, art: <path d="M3 24h8v-6h8v-6h8V6M22 10l5-5 5 5" /> },
}

const CELL =
  'group relative min-w-0 no-underline focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus hover:bg-surface-hover aria-[current]:bg-surface-raised'

/** The bar under the open step. Home's strip is taller, so its bar is its own and none flies across the page. */
function StepBar({ full }: { full: boolean }) {
  const transition = useMotionTransition(stepBarTransition)
  return <motion.span aria-hidden="true" layoutId={full ? 'journey-bar-home' : 'journey-bar'} transition={transition} className="absolute inset-x-0 bottom-0 z-1 h-0.75 bg-fg" />
}

const DRAWN_KEY = 'mushi:way-drawn'

/** True while the line is being drawn: once in a tab, the first time Home opens. */
function useDrawOnce(full: boolean): boolean {
  const [draw, setDraw] = useState(false)
  useLayoutEffect(() => {
    if (!full) return
    try {
      if (window.sessionStorage.getItem(DRAWN_KEY)) return
      window.sessionStorage.setItem(DRAWN_KEY, '1')
    } catch {
      return
    }
    setDraw(true)
    const done = setTimeout(() => setDraw(false), 2000)
    return () => {
      clearTimeout(done)
      setDraw(false)
    }
  }, [full])
  return draw
}

export function JourneyStrip({ place, now, full }: Props) {
  const draw = useDrawOnce(full)
  return (
    <nav
      aria-label="The five steps"
      data-testid="journey-strip"
      data-full={full ? '' : undefined}
      data-draw={draw ? '' : undefined}
      className={`journey-strip relative hidden shrink-0 border-b border-edge bg-surface-root md:grid ${full ? 'h-36' : 'h-13'}`}
    >
      <Link to="/dashboard" aria-current={place === 'home' ? 'step' : undefined} className={`${CELL} flex flex-col justify-center pl-4 xl:pl-5 ${full ? 'justify-end pb-3' : ''}`}>
        {full ? (
          <svg viewBox="0 0 24 24" className="mb-2 size-6 text-fg" {...INK} aria-hidden="true">
            <path d="M4 11l8-7 8 7v9H4z" />
          </svg>
        ) : null}
        <span className="text-base font-semibold text-fg">Home</span>
        {full ? <span className="text-sm text-fg-secondary">Start here</span> : null}
        {place === 'home' ? <StepBar full={full} /> : null}
      </Link>
      {JOURNEY_STEPS.map((id, i) => {
        const step = NAV_PARENTS[id]
        const what = now[id]
        const current = place === id
        return (
          <Link
            key={id}
            to={step.path!}
            aria-current={current ? 'step' : undefined}
            data-testid={`journey-step-${id}`}
            className={`${CELL} flex min-w-0 ${full ? 'flex-col justify-end px-3 pb-3 xl:pl-5' : 'items-center gap-2.5 px-3 xl:pl-5'}`}
          >
            <span
              aria-hidden="true"
              data-way-mark=""
              style={{ '--mark': i, ...(full ? { top: AT[id] + LINE_TOP } : {}) } as CSSProperties}
              className={`grid size-6 shrink-0 place-items-center rounded-full border-2 border-fg text-sm font-bold leading-none tabular-nums ${full ? 'absolute z-2 -translate-y-1/2' : ''} ${current ? 'bg-fg text-surface-raised' : 'bg-surface-raised text-fg'}`}
            >
              {i + 1}
            </span>
            {full ? (
              <svg viewBox="0 0 34 34" data-way-mark="" data-way-art={id} style={{ '--mark': i + 0.6, top: PICTURE[id].top, left: '58%' } as CSSProperties} className="absolute z-2 size-8 text-fg" {...INK} aria-hidden="true">
                {PICTURE[id].art}
              </svg>
            ) : null}
            <span className="min-w-0">
              <span className="flex w-fit items-center gap-2 text-base font-semibold leading-tight text-fg">
                {step.title}
                {what?.mark}
              </span>
              <span className={`truncate text-sm leading-snug text-fg-secondary ${full ? 'block' : 'hidden lg:block'}`}>{step.say}</span>
              {/* The line keeps its place while the counts load, so the numbers never push the page. */}
              {full ? <span className="block min-h-5 truncate text-sm leading-snug font-medium text-fg">{what?.line ? <span className="motion-safe:animate-mushi-fade-in">{what.line}</span> : null}</span> : null}
            </span>
            {current ? <StepBar full={full} /> : null}
          </Link>
        )
      })}
      {full ? (
        <span aria-hidden="true" className="journey-line pointer-events-none absolute top-3 right-0 z-1 h-20 overflow-hidden text-fg">
          <span className="journey-line-window block h-full overflow-hidden">
            <svg viewBox="0 0 500 80" preserveAspectRatio="none" className="block h-full w-full">
              <path d={DIP} className="fill-danger/10" />
              <path d={LINE} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            </svg>
          </span>
        </span>
      ) : null}
    </nav>
  )
}
