/**
 * FILE: apps/admin/src/components/home/WhereBugsStand.tsx
 * PURPOSE: The app's bugs on their way, in one picture (lib/bugWay.ts): the open ones lie at the bottom, worst
 *          first, a mark each; the fixes climb; what shipped stands level again, and what somebody saw work
 *          has its seal. Under each place its number, which opens the list it counts.
 *
 *          Every number counts bugs, and each bug stands in one place: Open and Being fixed are the same
 *          counts as the Bugs page's tabs, Live and Confirmed are the ones shipped in the promise's window
 *          (30 days). The fixes themselves (tries, pull requests) are a line of words under the picture.
 *          REGRESSION: "13 being fixed" counted fixes beside "Fixing 5" on Bugs, and the merged ones stood
 *          under Live as well (2026-12-25).
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { bugsPerMark, markRule } from '../../lib/bugPile'
import { WAY_CLIMB, WAY_FLOOR, WAY_WEIGHT, wayFallPath, wayGapPath, wayPath, wayPoint, wayYAt, type WayBox } from '../../lib/bugWay'
import { SEVERITIES, SEVERITY_LABEL, type HomeRelease, type HomeSection, type SeverityKey } from '../../lib/projectHome'
import type { PromiseHealthData } from '../../lib/promiseHealth'
import { releaseProgress, stationShown } from '../../lib/releaseStations'
import { stuckViewHref } from '../../lib/stuckView'
import { CONFIRMED_WORD, DONE_STATUS_HINT, LIVE_WORD } from '../../lib/doneWords'
import { ReleaseTrainLine } from '../release/ReleaseStations'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Section } from '../ui'
import { HomeSectionBody } from './HomeSectionBody'
import { LiveLine } from './ReleaseCard'

const HEIGHT = 168
const CELL = 11
const MARK: Record<SeverityKey, { d: string; ink: string }> = {
  critical: { d: 'M0-4.4 4.6 4H-4.6z', ink: 'fill-danger' },
  high: { d: 'M0-4.6 4.6 0 0 4.6-4.6 0z', ink: 'fill-warn' },
  medium: { d: 'M0-3.9a3.9 3.9 0 1 1 0 7.8a3.9 3.9 0 0 1 0-7.8z', ink: 'fill-sev-medium-dot' },
  low: { d: 'M0-3.1a3.1 3.1 0 1 1 0 6.2a3.1 3.1 0 0 1 0-6.2z', ink: 'fill-surface-raised stroke-ok stroke-[1.6]' },
  unrated: { d: 'M0-3.1a3.1 3.1 0 1 1 0 6.2a3.1 3.1 0 0 1 0-6.2z', ink: 'fill-fg-faint' },
}
const ON_THE_WAY: Partial<Record<HomeRelease['stations'][number]['id'], string>> = { fix: 'being written or reviewed', ci: 'in CI', train: 'waiting to merge' }

/** Marks from the ground up, row by row. One row that is not full spreads over the whole place. */
function pile(n: number, from: number, to: number, ground: (x: number) => number, spread = false): Array<{ x: number; y: number }> {
  const cols = colsIn(from, to)
  return Array.from({ length: n }, (_, i) => {
    const x = spread && n <= cols ? from + ((i + 0.5) / n) * (to - from) : from + (i % cols) * CELL + CELL / 2
    return { x, y: ground(x) - 9 - Math.floor(i / cols) * CELL }
  })
}
const colsIn = (from: number, to: number) => Math.max(1, Math.floor((to - from) / CELL))

export function WhereBugsStand({ section, promises, projectId }: { section: HomeSection<HomeRelease>; promises: PromiseHealthData | null; projectId: string }) {
  return (
    <Section title="Where your bugs stand" id="home-way">
      <HomeSectionBody section={section} what="where the bugs stand" notConnectedText="Connect your GitHub repo to see fixes move toward a release.">
        {(r) => <Picture release={r} promises={promises} projectId={projectId} />}
      </HomeSectionBody>
    </Section>
  )
}

function Picture({ release: r, promises, projectId }: { release: HomeRelease; promises: PromiseHealthData | null; projectId: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(480)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => { if (el.clientWidth > 0) setWidth(el.clientWidth) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(read)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  const box: WayBox = { width, top: 56, floor: HEIGHT - 8, round: 14 }
  const pipeline = `/pipeline?project=${encodeURIComponent(projectId)}`

  const open = r.waiting
  const moving = r.stations.filter((s) => ON_THE_WAY[s.id] && stationShown(s) > 0)
  const fixes = moving.reduce((n, s) => n + stationShown(s), 0)
  // An older server does not count the bugs being fixed, and a count can fail: then no dot climbs.
  const climbing = r.fixing ?? null
  const { stuck } = releaseProgress(r.stations)

  const metric = promises?.promises.flatMap((p) => p.metrics).find((m) => m.id === 'confirmed_after_ship')
  const got = (key: string) => metric?.detail?.[key] ?? 0
  const live = metric ? got('not_seen') + got('no_chance') : null
  const confirmed = metric ? got('confirmed') : null
  const back = got('came_back')
  const days = metric?.windowDays ? `${metric.windowDays} days` : null

  // Nothing open and nothing being fixed: the app runs level, and that is the picture.
  const level = open?.total === 0 && (climbing ?? fixes) === 0
  const at = (share: number) => share * width
  const place = {
    open: [at(WAY_FLOOR.from) + 6, at(WAY_FLOOR.to)],
    climb: [at(WAY_CLIMB.from) + 6, at(WAY_CLIMB.to) - 4],
    live: [at(WAY_CLIMB.to) + 4, at(0.78)],
    confirmed: [at(0.8), width],
  } as const
  const deep = Math.floor((box.floor - box.top) / CELL)
  const high = Math.floor((box.top - 9) / CELL)
  const room = ([from, to]: readonly [number, number], rows: number) => colsIn(from, to) * rows
  const unit = bugsPerMark([
    { groups: open ? SEVERITIES.map((s) => open.counts[s]) : [], room: room(place.open, deep) },
    { groups: [climbing ?? 0], room: room(place.climb, 3) },
    { groups: [live ?? 0], room: room(place.live, high) },
    { groups: [confirmed ?? 0], room: room(place.confirmed, high) },
  ])
  const n = (count: number | null) => Math.ceil((count ?? 0) / unit)
  const worstFirst = open ? SEVERITIES.flatMap((s) => Array.from({ length: n(open.counts[s]) }, () => s)) : []
  const lying = pile(worstFirst.length, ...place.open, () => box.floor)
  const rising = pile(n(climbing), ...place.climb, (x) => wayYAt(box, x / width), true)
  const standing = pile(n(live), ...place.live, () => box.top)
  const sealed = pile(n(confirmed), ...place.confirmed, () => box.top)
  const rule = markRule(unit)

  return (
    <div className="space-y-3">
      <div ref={ref} className="min-w-0">
        <svg width={width} height={HEIGHT} className="block" fill="none" strokeLinecap="round" role="img" aria-label={[open ? `${open.total} open bugs` : null, climbing == null ? null : `${climbing} being fixed`, live == null ? null : `${live} live, not confirmed`, confirmed == null ? null : `${confirmed} confirmed`, back ? `${back} came back` : null].filter(Boolean).join(', ')}>
          {level ? null : <path d={wayGapPath(box)} className="fill-danger-muted" />}
          {back ? <path d={wayFallPath(box)} className="stroke-danger" strokeWidth={WAY_WEIGHT} /> : null}
          <path d={level ? `M2 ${box.top}H${width - 2}` : wayPath(box)} className={level ? 'stroke-ok' : 'stroke-fg'} strokeWidth={WAY_WEIGHT} />
          {level ? <text x={0} y={box.top + 38} className="fill-fg text-lg font-semibold">No bug is open. Your app runs level.</text> : null}
          {lying.map((p, i) => <path key={i} d={MARK[worstFirst[i]!].d} transform={`translate(${p.x} ${p.y})`} className={MARK[worstFirst[i]!].ink} />)}
          {rising.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={4} className="fill-fg" />)}
          {standing.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3.4} className="fill-surface-raised stroke-fg" strokeWidth={1.8} />)}
          {sealed.map((p, i) => <rect key={i} x={p.x - 4} y={p.y - 4} width={8} height={8} rx={1.5} transform={`rotate(-8 ${p.x} ${p.y})`} className="fill-ok" />)}
          {back ? <circle cx={wayPoint(box, 'live').x + 34} cy={box.floor} r={5} className="fill-danger" /> : null}
        </svg>
      </div>
      {/* mushi-mushi-allowlist: the four columns stand under their part of the drawn way */}
      <dl className="grid grid-cols-[40%_24%_16%_20%] text-sm" data-testid="home-way-numbers">
        <Place label={open?.total === 1 ? 'open bug' : 'open bugs'} n={open?.total ?? null} to="/reports?status=open">
          {open ? (
            <ul className="flex flex-wrap gap-x-1.5 sm:gap-x-2">
              {SEVERITIES.filter((s) => open.counts[s] > 0).map((s) => (
                <li key={s}>
                  <Link to={s === 'unrated' ? '/reports?status=open' : `/reports?status=open&severity=${s}`} title={SEVERITY_LABEL[s]} className="inline-flex min-h-6 items-center gap-0.5 tabular-nums text-fg-secondary hover:text-fg">
                    <svg viewBox="-6 -6 12 12" width={12} height={12} aria-hidden="true"><path d={MARK[s].d} className={MARK[s].ink} /></svg>
                    {open.counts[s]}
                    <span className="sr-only"> {SEVERITY_LABEL[s]}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-danger-foreground">Could not count them.</span>
          )}
        </Place>
        <Place label="being fixed" n={climbing} to="/reports?status=fixing">
          {climbing == null ? <span className="text-fg-secondary">Not counted.</span> : null}
        </Place>
        <Place label={LIVE_WORD.toLowerCase()} hint={DONE_STATUS_HINT.fixed} n={live} to="/promises">
          {days ? <span className="block text-fg-secondary" title={`Shipped in the last ${days}`}>{days}</span> : null}
        </Place>
        <Place label={CONFIRMED_WORD.toLowerCase()} hint={DONE_STATUS_HINT.verified} n={confirmed} to="/promises">
          {days ? <span className="block text-fg-secondary" title={`Shipped in the last ${days}`}>{days}</span> : null}
          {back ? (
            <Link to="/promises" className="inline-flex min-h-6 items-center gap-1 font-medium whitespace-nowrap text-danger-foreground underline underline-offset-2">
              <StatusGlyph tone="danger" />
              {back} back
            </Link>
          ) : null}
        </Place>
      </dl>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-rule-subtle pt-2 text-sm text-fg-secondary">
        {rule ? <span className="basis-full">{rule}</span> : null}
        {fixes > 0 || stuck > 0 ? (
          <span className="basis-full" data-testid="home-way-fixes">
            {fixes > 0 ? (
              <Link to={pipeline} className="hover:underline">
                <span className="font-medium text-fg">{fixes} {fixes === 1 ? 'fix' : 'fixes'}</span> on the way: {moving.map((s) => `${stationShown(s)} ${ON_THE_WAY[s.id]}`).join(', ')}
              </Link>
            ) : null}
            {stuck > 0 ? (
              <Link to={stuckViewHref(projectId)} className={`${fixes > 0 ? 'ml-3' : ''} inline-flex min-h-6 items-center gap-1.5 align-middle font-medium text-warn-foreground underline underline-offset-2`}>
                <StatusGlyph tone="warn" />
                {stuck} stuck
              </Link>
            ) : null}
          </span>
        ) : null}
        <ReleaseTrainLine train={r.train} href={pipeline} />
        {r.live !== undefined ? <LiveLine live={r.live} seenInApp={r.seenInApp ?? null} /> : null}
      </div>
    </div>
  )
}

function Place({ label, n, to, hint, children }: { label: string; n: number | null; to: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 pr-1.5 last:pr-0">
      <dt className="sr-only">{label}</dt>
      <dd>
        <Link to={to} title={hint} className="group/place block leading-5 text-fg">
          <span className="block text-2xl leading-8 font-semibold tabular-nums group-hover/place:underline">{n ?? '…'}</span>
          <span className="font-medium">{label}</span>
        </Link>
        {children}
      </dd>
    </div>
  )
}
