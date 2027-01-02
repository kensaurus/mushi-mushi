/**
 * FILE: apps/admin/src/components/ground/HomeGround.tsx
 * PURPOSE: Home's picture (ADR 0168): the first thing to do, and this app's bugs where they stand. Open ones lie
 *          in the hole, worst first; the ones being fixed climb out; each live fix is a flag, each confirmed one
 *          a tree. The number under each place opens those bugs; Live and Confirmed count 30 days and open all of them.
 *
 *          Every number counts bugs, and each bug stands in one place: Open and Being fixed are the same counts
 *          as the Bugs page's tabs, Live and Confirmed are the ones shipped in the promise's window (30 days).
 *          REGRESSION: "13 being fixed" counted fixes beside "Fixing 5" on Bugs, and the merged ones stood under
 *          Live as well (2026-12-25). So "fixes nobody has read" is a row of the list, not a place on the ground:
 *          those fixes are already live.
 */

import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { bugsPerMark, markRule } from '../../lib/bugPile'
import { bugCounts } from '../../lib/bugCounts'
import { DONE_STATUS_HINT, confirmedHow } from '../../lib/doneWords'
import { columnsIn, HOME_PLACES, homeGround, pileUp, type HomePlace, type Point } from '../../lib/groundShape'
import { publishBugs } from '../../lib/needsYouStore'
import type { PageLead } from '../../lib/pageContext'
import { SEVERITIES, SEVERITY_LABEL, UPDATES_HREF, openBugsOf, updatesText, type HomeRelease, type HomeSection } from '../../lib/projectHome'
import type { PromiseHealthData } from '../../lib/promiseHealth'
import { releaseProgress } from '../../lib/releaseStations'
import { severityLook } from '../../lib/severityTraffic'
import { stuckViewHref } from '../../lib/stuckView'
import { FixStartLine } from '../fixes/FixStartLine'
import { GroundBand, GroundNumber, GroundSay } from './GroundBand'
import { SeverityMark } from '../signal/SeverityMark'
import { Bug, Flag, Tree } from './marks'

const BUG = 25
const FLAG = 17
const TREE = 26
/** Rows of bugs in the hole, and of flags on the level, before one mark stands for several. */
const ROWS = 3

/** Where this app's bugs stand (lib/bugCounts), and what only the picture says about them. */
function homeCounts(release: HomeSection<HomeRelease> | undefined, promises: PromiseHealthData | null) {
  // "Not connected" (no repo, no deploy yet) still carries counts that were read; only an error has none.
  const r = release && release.status !== 'error' ? release.data : null
  const shipped = promises?.promises.flatMap((p) => p.metrics).find((m) => m.id === 'confirmed_after_ship')
  return {
    way: bugCounts(r?.waiting, r?.fixing, shipped),
    open: openBugsOf(r?.waiting),
    stuck: r ? releaseProgress(r.stations).stuck : 0,
    stuckNoFix: r?.stations.find((s) => s.id === 'waiting')?.stuck ?? 0,
    back: shipped?.detail?.came_back ?? 0,
  }
}

export function HomeGround({ lead, reading, purpose, release, promises, promisesRead, watched, canEdit, canPause, projectId, ready, className }: {
  lead: PageLead | null
  reading: boolean
  purpose: string
  release: HomeSection<HomeRelease> | undefined
  promises: PromiseHealthData | null
  /** The 30-day counts have answered, or failed. */
  promisesRead: boolean
  /** The app has sent a report before: only then can "0 open" mean that nothing is broken. */
  watched: boolean
  /** May say if a fix works. */
  canEdit: boolean
  /** May pause fixes: an owner or an admin. */
  canPause: boolean
  projectId: string
  ready: boolean
  className?: string
}) {
  const { way, ...rest } = homeCounts(release, promises)
  const c = { ...way, ...rest }
  // The line on the other pages shows these until it reads them again.
  useEffect(() => {
    if (ready) publishBugs(projectId, way)
  })
  const groups = c.open ? SEVERITIES.map((s) => c.open!.counts[s]) : []
  const scene = (w: number, h: number, ground: (points: readonly Point[]) => (x: number) => number) => {
    const points = homeGround(w, h)
    const y = ground(points)
    const span = (p: HomePlace) => [HOME_PLACES[p][0] * w, HOME_PLACES[p][1] * w] as const
    const unit = unitFor(w)
    const n = (count: number | null) => Math.ceil((count ?? 0) / unit)
    const worstFirst = SEVERITIES.flatMap((s) => Array.from({ length: n(c.open?.counts[s] ?? 0) }, () => s))
    const lying = pileUp(worstFirst.length, span('open'), y, BUG)
    const climbing = pileUp(n(c.fixing), span('fixing'), y, BUG)
    const flags = pileUp(n(c.live), span('live'), y, FLAG)
    const trees = pileUp(n(c.confirmed), span('confirmed'), y, TREE)
    const tilt = (x: number) => (Math.atan2(y(x + 5) - y(x - 5), 10) * 180) / Math.PI
    return {
      points,
      kenji: { at: 0.565 * w, pose: lead?.action ? ('magnify' as const) : ('wave' as const) },
      marks: (
        <>
          {lying.map(([x, by], i) => <Bug key={i} x={x} y={by} size={BUG} severity={worstFirst[i]!} i={i} />)}
          {climbing.map(([x, by], i) => <Bug key={i} x={x} y={by} size={BUG} severity="unrated" i={i} tilt={tilt(x)} />)}
          {/* The far rows first, so the near ones stand before them. */}
          {flags.map(([x, by], i) => <Flag key={i} x={x} y={by} i={i} />).reverse()}
          {trees.map(([x, by], i) => <Tree key={i} x={x} y={by} i={i} />)}
        </>
      ),
    }
  }
  const unitFor = (w: number) => {
    const room = (p: HomePlace, size: number, rows: number) => columnsIn(HOME_PLACES[p][0] * w, HOME_PLACES[p][1] * w, size) * rows
    return bugsPerMark([
      { groups, room: room('open', BUG, ROWS) },
      { groups: [c.fixing ?? 0], room: room('fixing', BUG, 1) },
      { groups: [c.live ?? 0], room: room('live', FLAG, ROWS) },
      { groups: [c.confirmed ?? 0], room: room('confirmed', TREE, 1) },
    ])
  }
  return (
    <GroundBand
      id="home"
      label="What to do now, and where your bugs are"
      ready={ready}
      className={`ground-home ${className ?? ''}`}
      data-testid="home-ground"
      say={<GroundSay lead={lead} purpose={purpose} reading={reading} testId="home-say" />}
      scene={({ w, h, ground }) => scene(w, h, ground)}
      numbers={(w) => (
        <>
        <ul className="ground-numbers ground-numbers-home" aria-label="Where your bugs are" data-testid="home-way-numbers">
          <GroundNumber n={c.open?.total ?? null} label={c.open?.total === 1 ? 'open bug' : 'open bugs'} unread={ready ? 'could not be counted' : 'counting…'} to="/reports?status=open" testId="ground-open">
            {c.open?.total === 0 ? (watched ? 'None is waiting for a fix' : c.open.updates ? null : 'No report has come in yet') : c.open ? (
              <ul className="flex flex-wrap gap-x-3">
                {SEVERITIES.filter((s) => c.open!.counts[s] > 0).map((s) => (
                  <li key={s}>
                    <Link to={s === 'unrated' ? '/reports?status=open' : `/reports?status=open&severity=${s}`} className="inline-flex min-h-6 items-center gap-1.5 tabular-nums hover:underline">
                      <span className={`sev-key ${severityLook(s).bg} ${severityLook(s).on}`}><SeverityMark severity={s} flat className="size-2.5" /></span>
                      {c.open!.counts[s]} {SEVERITY_LABEL[s].toLowerCase()}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {c.open?.updates ? <Link to={UPDATES_HREF} className="flex min-h-6 items-center underline underline-offset-2" data-testid="ground-updates">{updatesText(c.open.updates)}</Link> : null}
          </GroundNumber>
          <GroundNumber n={c.fixing} label="being fixed" unread={ready ? 'not counted' : 'counting…'} to="/reports?status=fixing" testId="ground-fixing">
            {c.stuck > 0 ? (
              <>
                <Link to={stuckViewHref(projectId)} className="inline-flex min-h-6 items-center underline underline-offset-2">{c.stuck} {c.stuck === 1 ? 'is' : 'are'} stuck</Link>
                {/* "5 fixes are stuck" stood beside "3 need you" on Fixes, and 3 of the 5 had no fix (2026-12-28). */}
                <span className="block">{[[c.stuckNoFix, 'without a fix'], [c.stuck - c.stuckNoFix, 'with a fix that waits']].filter(([n]) => Number(n) > 0).map((p) => p.join(' ')).join(', ')}</span>
              </>
            ) : null}
            {/* Newcomers looked for "stop the robot" in Settings: the switch stands on Fixes (2026-12-27). */}
            {c.fixing === 0 && c.open?.total ? <FixStartLine projectId={projectId} /> : !c.fixing ? null : <Link to="/fixes" className="flex min-h-6 items-center underline underline-offset-2">{canPause ? 'Watch or pause fixes' : 'Watch them on Fixes'}</Link>}
          </GroundNumber>
          <GroundNumber n={c.live} label={c.days ? `live in ${c.days} days` : 'live'} unread={promisesRead ? 'could not be counted' : 'counting…'} to="/reports?status=fixed" title={`${DONE_STATUS_HINT.fixed} Opens every live bug, older ones too.`} testId="ground-live">
            {/* Fixes counts the merged ones and the confirmed ones with these: 34 here, 39 there. */}
            {c.live ? <span className="block">Not confirmed yet</span> : null}
            {c.live && canEdit ? <Link to="/reports?status=fixed" className="inline-flex min-h-6 items-center underline underline-offset-2">Tried one? Say if it works</Link> : null}
          </GroundNumber>
          <GroundNumber n={c.confirmed} label="confirmed" unread={promisesRead ? 'could not be counted' : 'counting…'} to="/reports?status=verified" title={`${DONE_STATUS_HINT.verified} Opens every confirmed bug, older ones too.`} testId="ground-confirmed">
            {/* Under the number, where its neighbour's words have room: "4 confirmed" stood beside 9 on Bugs (2026-12-28). */}
            {c.confirmed != null && c.days ? <span className="block">In the last {c.days} days</span> : null}
            {c.back > 0 ? <Link to="/promises" className="inline-flex min-h-6 items-center gap-1 font-medium underline underline-offset-2"><span aria-hidden="true">↩</span>{c.back} came back after a fix</Link> : c.confirmed ? confirmedHow(c.confirmed, c.quiet) : c.confirmed === 0 && !c.days ? 'None yet' : null}
          </GroundNumber>
        </ul>
        {ready && w > 0 && markRule(unitFor(w)) ? <div className="ground-notes" data-testid="home-ground-rule">{markRule(unitFor(w))!.replace('One mark', 'One drawn bug, flag or tree')}</div> : null}
        </>
      )}
    />
  )
}
