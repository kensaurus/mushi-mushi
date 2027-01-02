/**
 * FILE: apps/admin/src/components/ground/GroundBand.tsx
 * PURPOSE: The picture over Home and All apps (ADR 0168) and over one bug (BugGround). One band says three things, always in the same
 *          places: what to do now, with the page's one filled button (`GroundSay`); where the bugs are (the
 *          drawn ground); and how many (`GroundNumbers`, on the soil under each place). The words are the
 *          page's first task (lib/homeFirst, lib/appSignals, lib/fixQueue); the band decides nothing itself.
 *
 *          - The band stands from the first frame, at one height: words and marks arrive inside it, and the
 *            page under it does not move. Long words make it taller; nothing is cut.
 *          - It enters once per page until the tab is reloaded, when what it shows has been read. A later reload draws the new
 *            count without a second entrance. Under reduced motion it is a still picture.
 *          - The drawing is hidden from assistive tech: every number in it is a word under it.
 */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { MascotPose } from '../../lib/fieldGuide'
import { groundPath, groundY, steady, type Point } from '../../lib/groundShape'
import type { PageLead } from '../../lib/pageContext'
import { openAppOnly } from '../../lib/projectScope'
import { Mascot } from '../mascot/Mascot'
import { Btn } from '../ui'

export interface GroundScene {
  points: Point[]
  marks?: ReactNode
  /** Where Kenji stands, in px from the left. He is left out when the words need the room. */
  /** `small`: a third of the height, under the words and not beside them. */
  kenji?: { at: number; pose: MascotPose; small?: boolean } | null
  /** Signs and other things that are links or pictures: placed by the page, over the drawing. */
  over?: ReactNode
}

interface Props {
  /** One per page: the entrance is remembered under it. */
  id: string
  label: string
  /** Everything the picture counts has been read. */
  ready: boolean
  size?: 'page' | 'bug' | 'place'
  say: ReactNode
  scene: (box: { w: number; h: number; ground: (points: readonly Point[]) => (x: number) => number }) => GroundScene
  /** What stands on the soil under the picture; the function gets the picture's width. */
  numbers?: ReactNode | ((width: number) => ReactNode)
  /** The page adds no padding of its own (a page of panes); else the band takes it back. */
  className?: string
  'data-testid'?: string
}

/** On a padded page the band takes the page's padding back on three sides. */
export const GROUND_BLEED = '-mx-4 -mt-4 phone:-mt-2 sm:-mx-5 xl:-mx-6'

const entered = new Set<string>()
const ENTRANCE_MS = 2200
/** The figure and its room. */
const KENJI = 132
const KENJI_SMALL = 76

const heightOn = (points: readonly Point[]) => (x: number) => groundY(points, x)

export function GroundBand({ id, label, ready, size = 'page', say, scene, numbers, className = '', 'data-testid': testId }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const sayRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ w: number; h: number; sayRight: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const words = sayRef.current?.firstElementChild as HTMLElement | null | undefined
      const next = { w: el.clientWidth, h: el.clientHeight, sayRight: words ? words.offsetLeft + words.offsetWidth : 0 }
      if (next.w > 0) setBox((was) => (was && was.w === next.w && was.h === next.h && was.sayRight === next.sayRight ? was : next))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(read)
    seen.observe(el)
    if (sayRef.current?.firstElementChild) seen.observe(sayRef.current.firstElementChild)
    return () => seen.disconnect()
  }, [ready])

  const [entering, setEntering] = useState(false)
  const [drawn, setDrawn] = useState(false)
  if (ready && !drawn) {
    setDrawn(true)
    if (!entered.has(id)) setEntering(true)
  }
  useEffect(() => {
    if (!entering) return
    entered.add(id)
    const done = setTimeout(() => setEntering(false), ENTRANCE_MS)
    return () => clearTimeout(done)
  }, [entering, id])

  const drawing = box ? scene({ w: box.w, h: box.h, ground: heightOn }) : null
  const kenji = drawing?.kenji && box && (drawing.kenji.small || drawing.kenji.at - KENJI / 2 > box.sayRight + 8) ? drawing.kenji : null
  const tall = kenji?.small ? KENJI_SMALL : KENJI
  return (
    <section aria-label={label} className={`ground ${className}`} data-ground={size} data-page-note="" data-entering={entering || undefined} data-testid={testId}>
      <div ref={ref} className="ground-view">
        {box && drawing ? (
          <>
            <Land w={box.w} h={box.h} points={drawing.points}>{ready ? drawing.marks : null}</Land>
            {kenji ? (
              <div className="ground-kenji" style={{ left: kenji.at - tall / 2, top: groundY(drawing.points, kenji.at) - tall + 5, width: tall, height: tall }} aria-hidden="true">
                <Mascot pose={kenji.pose} size={kenji.small ? 'bug' : 'ground'} surface="line" />
              </div>
            ) : null}
            {ready ? drawing.over : null}
          </>
        ) : null}
        <div ref={sayRef} className="ground-say">{say}</div>
      </div>
      {typeof numbers === 'function' ? numbers(box?.w ?? 0) : numbers}
    </section>
  )
}

/** Sky, hills, soil and grass. Stones and grass stay where they are for one width. */
function Land({ w, h, points, children }: { w: number; h: number; points: Point[]; children: ReactNode }) {
  const clip = useId()
  const line = groundPath(points)
  const still = useMemo(() => {
    const at = (up: readonly number[]) => groundPath(up.map((y, i) => [(i / (up.length - 1)) * w, h * (1 - y)] as const))
    const next = steady(11)
    const y = (x: number) => groundY(points, x)
    let grass = ''
    for (let x = 14; x < w - 6; x += 30 + next() * 46) {
      if (Math.abs(y(x + 4) - y(x)) > 0.8) continue
      const g = Math.round(y(x) * 10) / 10
      const gx = Math.round(x)
      grass += `M${gx} ${g}q-1-4-3-7M${gx} ${g}v-8M${gx} ${g}q1-4 3-7`
    }
    const stones = Array.from({ length: Math.round(w / 46) }, () => {
      const x = next() * w
      return { x, y: y(x) + 17 + next() * Math.max(0, h - y(x) - 30), rx: 3 + next() * 6, dark: next() > 0.5 }
    }).filter((s) => s.y < h - 12)
    return { far: at([0.5, 0.64, 0.52, 0.72, 0.55, 0.78, 0.6]), near: at([0.42, 0.5, 0.38, 0.52, 0.44, 0.6]), grass, stones }
    // `line` stands for the points: a new array with the same places draws nothing new.
  }, [w, h, line])
  const soil = `${line}V${h}H0Z`
  const deep = groundPath([[0, h - 3], [w * 0.25, h - 9], [w * 0.5, h - 3], [w * 0.75, h - 9], [w, h - 4]])
  return (
    <svg className="ground-land" width={w} height={h} aria-hidden="true" focusable="false">
      <path d={`${still.far}V${h}H0Z`} className="ground-hill fill-ground-far" />
      <path d={`${still.near}V${h}H0Z`} className="ground-hill fill-ground-near" />
      <clipPath id={clip}><path d={soil} /></clipPath>
      <path d={soil} className="fill-ground-soil" />
      <g clipPath={`url(#${clip})`}>
        {still.stones.map((s, i) => <ellipse key={i} cx={s.x} cy={s.y} rx={s.rx} ry={s.rx * 0.5} className={s.dark ? 'fill-ground-stone-dark' : 'fill-ground-stone'} />)}
        <path d={line} className="fill-none stroke-ground-grass" strokeWidth={22} />
      </g>
      <path d={`${deep}V${h}H0Z`} className="fill-ground-deep" />
      <path d={line} className="fill-none stroke-ground-ink" strokeWidth={3} />
      <path d={still.grass} className="fill-none stroke-ground-ink" strokeWidth={1.5} strokeLinecap="round" />
      {children}
    </svg>
  )
}

/**
 * What to do now: one sentence, why, and its button. `purpose` says what the page is for, in small words, and
 * stands alone while the task is still being read.
 */
export function GroundSay({ lead, purpose, reading = false, beside = false, testId = 'ground-say' }: { lead: PageLead | null; purpose: string; /** The task is on its way. */ reading?: boolean; /** The button stands at the right end, for a wide band. */ beside?: boolean; testId?: string }) {
  const action = lead?.action
  const app = action?.projectId
  return (
    <div className={beside ? 'ground-words ground-words-beside' : 'ground-words'} data-testid={testId} aria-busy={reading || undefined}>
      <div className="min-w-0">
        <h2 className="ground-title" {...lead?.fact}>{lead?.headline ?? purpose}</h2>
        {lead?.facts ? <p className="mt-1 text-base leading-snug text-pretty text-fg" data-testid="ground-facts">{lead.facts}</p> : null}
        {lead ? <p className="sr-only">{purpose}</p> : reading ? <p className="mt-1 text-base leading-snug text-fg" role="status">Looking for what needs you first…</p> : null}
      </div>
      {action ? (
        <Btn
          kind="open"
          size="md"
          variant="primary"
          className="shrink-0"
          data-testid="ground-action"
          {...(action.external ? { href: action.to } : { to: action.to, onClick: app ? () => openAppOnly(app) : undefined })}
        >
          {action.label}
        </Btn>
      ) : null}
    </div>
  )
}

/** One number on the soil: how many, of what, and the list that holds them. A count nobody has is words, never 0, and opens nothing; so does 0. */
export function GroundNumber({ n, atLeast = false, label, unread, to, onClick, title, children, testId }: {
  n: number | null
  /** The read was cut short: there are more. */
  atLeast?: boolean
  label: string
  /** Said in place of the number when it is not known. */
  unread?: string
  to?: string
  onClick?: () => void
  title?: string
  children?: ReactNode
  testId?: string
}) {
  const words = n === null ? <><span className="inline-block first-letter:uppercase">{label}:</span> <span className="font-normal">{unread ?? 'not counted'}</span></> : <><span className="ground-n tabular-nums">{n.toLocaleString('en-US')}{atLeast ? '+' : ''}</span> {label}</>
  return (
    <li className="min-w-0" data-testid={testId}>
      {to && n ? <Link to={to} onClick={onClick} title={title} className="ground-count ground-count-link">{words}</Link> : <span className="ground-count" title={title}>{words}</span>}
      {children ? <div className="ground-under">{children}</div> : null}
    </li>
  )
}

/** @internal For tests: the next band enters again. */
export function resetGroundEntrance(): void {
  entered.clear()
}
