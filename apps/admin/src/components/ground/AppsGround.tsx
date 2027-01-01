/**
 * FILE: apps/admin/src/components/ground/AppsGround.tsx
 * PURPOSE: The picture over All apps (ADR 0168): the app to start with, and one hole per app, worst first, as deep
 *          as its open bugs. The app's sign stands beside its hole; its number, on the soil under it, opens that
 *          app's bugs. When something other than bugs is what is wrong with the app, that stands
 *          under its name, so the order (lib/appSignals) never looks wrong beside the holes.
 *          As many apps as fit; the list under the picture has all of them, and the picture says how many it left out.
 *          The apps' answer has no severities, so the bugs here have one colour, grey: not rated here.
 */

import { Link } from 'react-router-dom'
import { bugsPerMark, markRule } from '../../lib/bugPile'
import type { AppSignals } from '../../lib/appSignals'
import { APP_LEVEL, appPlaces, appsGround, appsThatFit, columnsIn, type AppPlace } from '../../lib/groundShape'
import { appLink, openApp } from '../../lib/openApp'
import { UPDATES_HREF } from '../../lib/projectHome'
import type { PageLead } from '../../lib/pageContext'
import type { IconFor } from '../portfolio/AppIconChips'
import { ProjectFavicon } from '../ProjectFavicon'
import { GroundBand, GroundNumber, GroundSay } from './GroundBand'
import { Bug } from './marks'

const BUG = 18
/** The band's own side padding (.ground --ground-side). */
const sideOf = (width: number) => (width < 640 ? 16 : 24)
const ROW = BUG * 0.62
/** Rows the deepest hole holds before one drawn bug stands for several. */
const ROWS = 5

/** The apps that fit, their places, and how many bugs one drawn bug is. */
function layOut(ranked: readonly AppSignals[], width: number): { apps: readonly AppSignals[]; places: AppPlace[]; unit: number } {
  const side = sideOf(width)
  const room = Math.max(0, width - 2 * side)
  const apps = ranked.slice(0, appsThatFit(room, ranked.length))
  const flat = appPlaces(room, apps.map(() => 1), ROW)
  const cols = flat[0] ? columnsIn(flat[0].hole[0], flat[0].hole[1], BUG) : 1
  const unit = bugsPerMark(apps.map((a) => ({ groups: [a.openBugs.value], room: cols * ROWS })))
  const rows = apps.map((a) => Math.ceil(Math.ceil(a.openBugs.value / unit) / cols))
  const places = appPlaces(room, rows, ROW).map((p) => ({ ...p, x: p.x + side, hole: [p.hole[0] + side, p.hole[1] + side] as const }))
  return { apps, places, unit }
}

export function AppsGround({ lead, reading, purpose, ranked, iconFor, className }: {
  lead: PageLead | null
  reading: boolean
  purpose: string
  /** Worst first (lib/appSignals rankApps). */
  ranked: readonly AppSignals[]
  iconFor: IconFor
  className?: string
}) {
  return (
    <GroundBand
      id="apps"
      label="Which app to start with, and how many bugs each has"
      ready={!reading}
      className={`ground-apps ${className ?? ''}`}
      data-testid="apps-ground"
      say={<GroundSay lead={lead} purpose={purpose} reading={reading} beside testId="apps-say" />}
      scene={({ w, h, ground }) => {
        const { apps, places, unit } = layOut(ranked, w)
        const points = appsGround(w, h, places)
        const y = ground(points)
        return {
          points,
          marks: apps.map((a, i) => {
            const { hole } = places[i]!
            const cols = columnsIn(hole[0], hole[1], BUG)
            return Array.from({ length: Math.ceil(a.openBugs.value / unit) }, (_, n) => {
              const x = hole[0] + BUG / 2 + (n % cols) * BUG * 0.86
              return <Bug plain key={`${a.card.projectId}-${n}`} x={x} y={y(x) - Math.floor(n / cols) * ROW} size={BUG} severity="unrated" i={i * 2 + n} />
            })
          }),
          over: (
            <>
              {apps.map((a, i) => (
                <span key={a.card.projectId} className="ground-sign" style={{ left: places[i]!.x, bottom: APP_LEVEL - 2 }} aria-hidden="true">
                  <ProjectFavicon {...iconFor(a.card.projectId)} size={22} />
                </span>
              ))}
            </>
          ),
        }
      }}
      numbers={(w) => {
        const { apps, places, unit } = layOut(ranked, w)
        const left = ranked.length - apps.length
        const notes = [markRule(unit)?.replace('One mark', 'One drawn bug'), left > 0 ? `${left} more ${left === 1 ? 'app is' : 'apps are'} in the list below.` : null].filter(Boolean)
        if (apps.length === 0) return <div className="ground-numbers" aria-hidden="true"><span className="ground-count">&nbsp;</span></div>
        return (
          <>
          <ul className="ground-numbers ground-numbers-apps" style={{ gridTemplateColumns: places.map((p) => `${p.w}px`).join(' ') }} aria-label="Open bugs in each app" data-testid="apps-ground-numbers">
            {apps.map((a) => {
              const { projectId, name } = a.card
              const top = a.reasons[0]
              const inList = `${a.openBugs.value} ${a.openBugs.value === 1 ? 'bug' : 'bugs'}`
              return (
                <GroundNumber
                  key={projectId}
                  n={a.openBugs.atLeast && a.openBugs.value === 0 ? null : a.openBugs.value}
                  atLeast={a.openBugs.atLeast}
                  label={a.openBugs.value === 1 && !a.openBugs.atLeast ? 'open bug' : 'open bugs'}
                  unread="not read"
                  to={appLink('/reports?status=open', projectId)}
                  onClick={() => openApp(projectId)}
                  title={`Open the list of ${name}: ${inList}`}
                  testId={`ground-app-${projectId}`}
                >
                  <span className="block truncate font-semibold text-on-deep" title={name}>{name}</span>
                  {a.updates ? <Link to={appLink(UPDATES_HREF, projectId)} onClick={() => openApp(projectId)} className="block text-xs leading-4 text-pretty underline underline-offset-2" data-testid={`ground-updates-${projectId}`}>{a.updates}</Link> : null}
                  {top && top.id !== 'bugs' && top.id !== 'updates' ? (
                    <Link to={appLink(top.to, projectId)} onClick={() => openApp(projectId)} className="block text-xs leading-4 text-pretty underline-offset-2 hover:underline">{top.short}</Link>
                  ) : null}
                </GroundNumber>
              )
            })}
          </ul>
          {notes.length ? <div className="ground-notes" data-testid="apps-ground-notes">{notes.join(' ')}</div> : null}
          </>
        )
      }}
    />
  )
}
